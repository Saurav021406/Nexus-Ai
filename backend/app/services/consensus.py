"""Hybrid Consensus Engine.

    User Query
        |
   +----+----+
   |    |    |
   v    v       v
 Groq Nemotron 3.5 Gemma 4 26B          <- called in PARALLEL in full consensus mode
   |    |    |                (or fast-path cascading in tier="fast" mode)
   +----+----+
        v
 Hybrid Consensus Engine
        |
        +-- agreement_detection()      pairwise similarity between answers
        +-- contradiction_detection()  flags pairs that meaningfully diverge
        +-- confidence_scoring()       0-1 score for how much to trust the result
        +-- answer_ranking()           orders answers, not just picks the loudest
        +-- response_synthesis()       builds the final answer from the ranking
        v
    Final Answer

This is a WEIGHTED consensus engine, not simple majority voting: each
model has a trust weight (see MODEL_WEIGHTS) that factors into both ranking
and confidence, alongside how much the models actually agreed with each
other.

Used everywhere an agent needs a single LLM-authored answer: the domain
specialists, report generation, chat, quality/security review, and chart
suggestion. Only raises if ALL three providers fail - callers always get
*some* answer as long as at least one model responded.

Supports two tiers:
- tier="fast": Single fast model (Groq) with fallback cascade (~300ms latency, 1/3 token cost).
- tier="full": Full 3-way parallel execution with weighted ranking & contradiction scoring.

Note: this module is for plain prompt -> text/JSON calls. The separate
Agents-SDK path (agents/model_provider.py) has its own model wiring, since
that layer must return tool-calls/handoffs the SDK understands, which a
merged 3-way answer can't represent - see that file's docstring.
"""

from __future__ import annotations

import json
import random
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field

from openai import APIError, OpenAI
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.config import settings

GROQ_MODEL_NAME = "openai/gpt-oss-120b"
NVIDIA_MODEL_NAME = "nvidia/nemotron-3.5-super-vl-120b-a12b"
GEMMA_MODEL_NAME = "google/gemma-4-26b-a4b-it:free"

# Relative trust weights used to rank answers and weigh confidence. Not a
# benchmark score - just this project's judgment on whose answer to lean on
# more heavily when models disagree. Must sum to 1.0.
MODEL_WEIGHTS = {
    "gemma": 0.40,
    "nvidia": 0.35,
    "groq": 0.25,
}

# Below this pairwise similarity, two models' answers are flagged as an
# actual disagreement rather than just different wording of the same thing.
CONTRADICTION_THRESHOLD = 0.35


def _groq_client() -> OpenAI:
    # max_retries=0: we already have our own retry+fallback design
    # (_call_with_retry's short 1-2.5s backoff, plus the tier="fast"
    # cascade moving to the next provider on ANY failure). The OpenAI SDK's
    # own default retry behavior additionally honors the provider's
    # Retry-After header, which can be 10-40+ seconds on a 429 - that
    # sleep happens silently INSIDE this call, before our own fallback
    # logic ever gets a chance to react, turning a "fast" cascade into a
    # multi-minute stall. Disabling it lets our own faster retry/fallback
    # strategy actually run instead of being blocked by the SDK's.
    return OpenAI(base_url="https://api.groq.com/openai/v1", api_key=settings.groq_api_key, timeout=20, max_retries=0)


def _nvidia_client() -> OpenAI:
    return OpenAI(base_url="https://integrate.api.nvidia.com/v1", api_key=settings.nvidia_api_key, timeout=20, max_retries=0)


def _openrouter_client() -> OpenAI:
    return OpenAI(
        base_url="https://openrouter.ai/api/v1",
        api_key=settings.openrouter_api_key,
        timeout=15,
        max_retries=0,
    )


def _response_text(completion, provider: str) -> str:
    choices = getattr(completion, "choices", None)
    if not choices:
        raise ValueError(f"{provider} returned no choices")

    choice = choices[0]
    message = getattr(choice, "message", None)
    content = getattr(message, "content", None)
    if not isinstance(content, str) or not content.strip():
        finish_reason = getattr(choice, "finish_reason", None)
        detail = f" (finish_reason={finish_reason})" if finish_reason else ""
        raise ValueError(f"{provider} returned no text content{detail}")

    return content.strip()


def _call_groq(prompt: str, temperature: float, max_tokens: int) -> str:
    completion = _groq_client().chat.completions.create(
        model=GROQ_MODEL_NAME,
        messages=[{"role": "user", "content": prompt}],
        temperature=temperature,
        max_tokens=max_tokens,
    )
    return _response_text(completion, "Groq")


def _call_nvidia(prompt: str, temperature: float, max_tokens: int) -> str:
    openrouter_model = settings.nvidia_openrouter_model
    if openrouter_model.startswith("nvidia/") and openrouter_model.endswith(":free") and settings.openrouter_api_key:
        try:
            completion = _openrouter_client().chat.completions.create(
                model=openrouter_model,
                messages=[{"role": "user", "content": prompt}],
                temperature=temperature,
                max_tokens=max_tokens,
                extra_body={"provider": {"max_price": {"prompt": 0, "completion": 0}}},
            )
            return _response_text(completion, "NVIDIA via OpenRouter")
        except (APIError, ValueError):
            # Route the same text task through NVIDIA directly if the free route is busy.
            pass

    client = _nvidia_client()

    def request(token_limit: int):
        return client.chat.completions.create(
            model=settings.nvidia_text_model or NVIDIA_MODEL_NAME,
            messages=[{"role": "user", "content": prompt}],
            temperature=temperature,
            top_p=0.95,
            max_tokens=token_limit,
        )

    completion = request(max_tokens)
    try:
        return _response_text(completion, "NVIDIA")
    except ValueError as error:
        if max_tokens >= 512 or "finish_reason=length" not in str(error):
            raise

    return _response_text(request(512), "NVIDIA")


def _call_gemma(prompt: str, temperature: float, max_tokens: int) -> str:
    completion = _openrouter_client().chat.completions.create(
        model=GEMMA_MODEL_NAME,
        messages=[{"role": "user", "content": prompt}],
        temperature=min(temperature, 1.0),
        max_tokens=max_tokens,
    )
    return _response_text(completion, "Gemma")


_PROVIDERS = {
    "groq": _call_groq,
    "nvidia": _call_nvidia,
    "gemma": _call_gemma,
}

# Keep the free OpenRouter tier to one attempt so provider throttling does
# not hold the consensus response open for repeated timeout windows.
_PROVIDER_RETRIES = {"groq": 1, "nvidia": 1, "gemma": 0}

_RETRYABLE_MARKERS = ("429", "too many requests", "timed out", "timeout", "rate limit")


def _call_with_retry(fn, prompt: str, temperature: float, max_tokens: int, *, retries: int = 2) -> str:
    last_error: Exception | None = None
    for attempt in range(retries + 1):
        try:
            return fn(prompt, temperature, max_tokens)
        except Exception as e:
            last_error = e
            is_retryable = any(marker in str(e).lower() for marker in _RETRYABLE_MARKERS)
            if not is_retryable or attempt == retries:
                raise
            delay = (2 ** attempt) + random.uniform(0, 0.5)  # 1-1.5s, then 2-2.5s
            time.sleep(delay)
    raise last_error  # pragma: no cover - loop always returns or raises above


# Stable display/tie-break order, independent of which finishes first.
_ORDER = {"gemma": 0, "nvidia": 1, "groq": 2}


@dataclass
class ModelAnswer:
    name: str
    weight: float
    text: str | None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.text is not None


@dataclass
class RankedAnswer:
    """An answer plus its composite rank score, produced by answer_ranking()."""

    answer: ModelAnswer
    rank_score: float  # 0-1, blends trust weight + agreement with the others


@dataclass
class ConsensusResult:
    answer: str
    responses: list[ModelAnswer] = field(default_factory=list)
    ranking: list[str] = field(default_factory=list)  # model names, best first
    agreement_score: float = 0.0
    contradictions: list[str] = field(default_factory=list)
    confidence: float = 0.0
    models_used: list[str] = field(default_factory=list)
    synthesis_notes: list[str] = field(default_factory=list)

    def to_meta_dict(self) -> dict:
        """Small JSON-safe summary of the consensus run, suitable for
        attaching to an API response or storing in traces."""
        return {
            "models_used": self.models_used,
            "ranking": self.ranking,
            "agreement_score": self.agreement_score,
            "confidence": self.confidence,
            "contradictions": self.contradictions,
            "synthesis_notes": self.synthesis_notes,
        }


# ---------------------------------------------------------------------------
# Stage 1: parallel calls
# ---------------------------------------------------------------------------

def _query_all_models(prompt: str, temperature: float, max_tokens: int) -> list[ModelAnswer]:
    """Calls Groq, NVIDIA, and OpenRouter-hosted Gemma at the same time via
    a thread pool. A model that raises doesn't block the others; it's
    recorded as a failed ModelAnswer instead."""
    answers: list[ModelAnswer] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        future_to_name = {
            pool.submit(
                _call_with_retry,
                fn,
                prompt,
                temperature,
                max_tokens,
                retries=_PROVIDER_RETRIES[name],
            ): name
            for name, fn in _PROVIDERS.items()
        }
        for future in as_completed(future_to_name):
            name = future_to_name[future]
            try:
                text = future.result()
                answers.append(ModelAnswer(name=name, weight=MODEL_WEIGHTS[name], text=text))
            except Exception as e:
                print(f"{name} failed in consensus engine: {e}")
                answers.append(ModelAnswer(name=name, weight=MODEL_WEIGHTS[name], text=None, error=str(e)))
    answers.sort(key=lambda a: _ORDER[a.name])
    return answers


# ---------------------------------------------------------------------------
# Fast Tier: single-model fast cascade
# ---------------------------------------------------------------------------

def _query_fast_tier(prompt: str, temperature: float, max_tokens: int, retries: int | None = None) -> ConsensusResult:
    """Fast-path tier: queries Groq first (~300ms), falling back to NVIDIA/Gemma
    only if Groq encounters a failure."""
    order = ["groq", "nvidia", "gemma"]
    errors: list[str] = []

    for name in order:
        fn = _PROVIDERS[name]
        try:
            text = _call_with_retry(
                fn, prompt, temperature, max_tokens, retries=_PROVIDER_RETRIES[name] if retries is None else retries
            )
            model_ans = ModelAnswer(name=name, weight=MODEL_WEIGHTS[name], text=text)
            return ConsensusResult(
                answer=text,
                responses=[model_ans],
                ranking=[name],
                agreement_score=1.0,
                contradictions=[],
                confidence=0.92,
                models_used=[name],
                synthesis_notes=[f"Fast tier response generated by {name}."],
            )
        except Exception as e:
            errors.append(f"{name}: {e}")
            continue

    raise RuntimeError(f"All fast-tier model providers failed. {' | '.join(errors)}")


# ---------------------------------------------------------------------------
# Stage 2: agreement detection
# ---------------------------------------------------------------------------

def agreement_detection(ok_answers: list[ModelAnswer]) -> tuple[list[list[float]], float]:
    """Pairwise TF-IDF cosine similarity between every model's answer - a
    lightweight, dependency-light stand-in for semantic similarity, good
    enough to tell "these three basically agree" from "these three said
    different things" without a 4th network call just to compare text.

    Returns (similarity_matrix, overall_agreement_score)."""
    texts = [a.text for a in ok_answers]
    if len(texts) < 2:
        return [[1.0]], 1.0  # nothing to compare against

    try:
        matrix = TfidfVectorizer(stop_words="english").fit_transform(texts)
        sim_matrix = cosine_similarity(matrix).tolist()
    except ValueError:
        # e.g. every answer was empty or pure stopwords
        sim_matrix = [[1.0 if a == b else 0.0 for b in texts] for a in texts]

    n = len(texts)
    pairs = [sim_matrix[i][j] for i in range(n) for j in range(i + 1, n)]
    agreement_score = sum(pairs) / len(pairs)
    return sim_matrix, agreement_score


# ---------------------------------------------------------------------------
# Stage 3: contradiction detection
# ---------------------------------------------------------------------------

def contradiction_detection(ok_answers: list[ModelAnswer], sim_matrix: list[list[float]]) -> list[str]:
    """Flags model pairs whose answers fall below CONTRADICTION_THRESHOLD -
    a cheap proxy for "these two are saying different/conflicting things"
    that a caller (or human reviewer) should look at."""
    flags = []
    for i in range(len(ok_answers)):
        for j in range(i + 1, len(ok_answers)):
            score = sim_matrix[i][j]
            if score < CONTRADICTION_THRESHOLD:
                flags.append(
                    f"{ok_answers[i].name} and {ok_answers[j].name} diverge significantly "
                    f"(similarity {score:.2f})"
                )
    return flags


# ---------------------------------------------------------------------------
# Stage 4: answer ranking
# ---------------------------------------------------------------------------

def answer_ranking(ok_answers: list[ModelAnswer], sim_matrix: list[list[float]]) -> list[RankedAnswer]:
    """Ranks answers by a WEIGHTED composite score - this is what makes the
    engine "weighted consensus" instead of simple majority voting. Each
    answer's score blends:
      - its model's static trust weight (MODEL_WEIGHTS), and
      - how closely it agrees with the OTHER answers (an answer that the
        other models corroborate ranks higher than an outlier, even if its
        raw model weight is slightly lower).
    Returns answers sorted best-first."""
    n = len(ok_answers)
    ranked: list[RankedAnswer] = []
    for i, ans in enumerate(ok_answers):
        if n > 1:
            others = [sim_matrix[i][j] for j in range(n) if j != i]
            corroboration = sum(others) / len(others)
        else:
            corroboration = 1.0
        rank_score = (0.6 * ans.weight / max(MODEL_WEIGHTS.values())) + (0.4 * corroboration)
        ranked.append(RankedAnswer(answer=ans, rank_score=rank_score))

    ranked.sort(key=lambda r: r.rank_score, reverse=True)
    return ranked


# ---------------------------------------------------------------------------
# Stage 5: confidence scoring
# ---------------------------------------------------------------------------

def confidence_scoring(
    agreement_score: float,
    ranked: list[RankedAnswer],
    total_providers: int,
    contradictions: list[str],
) -> float:
    """Blends: how much the models agreed, how dominant the top-ranked
    answer is over the rest, and how many of the 3 providers actually
    responed (fewer responses = less cross-checking = lower confidence).
    Penalized further if any contradictions were flagged."""
    top_score = ranked[0].rank_score
    score_total = sum(r.rank_score for r in ranked) or 1.0
    dominance = top_score / score_total
    availability = len(ranked) / total_providers

    confidence = (0.5 * agreement_score) + (0.3 * dominance) + (0.2 * availability)
    if contradictions:
        confidence *= 0.85  # penalize flagged disagreement between models
    return round(confidence, 3)


# ---------------------------------------------------------------------------
# Stage 6: response synthesis
# ---------------------------------------------------------------------------

def response_synthesis(ranked: list[RankedAnswer], contradictions: list[str]) -> tuple[str, list[str]]:
    """Builds the FINAL ANSWER from the ranking, rather than blindly
    returning the raw top pick. The top-ranked answer is the base (it's
    already the one the ranking stage decided was best-supported), but this
    is where disagreement gets surfaced instead of silently discarded: if
    other models meaningfully contradicted the winner, that's recorded as a
    synthesis note attached to the result so callers/UI can show it.

    Deliberately does NOT make a 4th LLM call to blend the texts together -
    that would add real latency/cost to every one of the dozens of calls
    this engine handles per analysis run, for a synthesis whose main job
    (surfacing disagreement) is already handled by the notes below."""
    notes: list[str] = []
    winner = ranked[0].answer

    if len(ranked) > 1:
        runner_up = ranked[1].answer
        was_contradicted = any(winner.name in c and runner_up.name in c for c in contradictions)
        if was_contradicted:
            notes.append(
                f"{winner.name} was selected (highest rank score), but {runner_up.name} "
                f"gave a meaningfully different answer - treat with some caution."
            )
        elif len(ranked) < 3:
            notes.append(f"Only {len(ranked)}/3 models responded ({winner.name} selected).")

    return winner.text, notes


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def get_consensus(
    prompt: str,
    *,
    temperature: float = 0.7,
    max_tokens: int = 1024,
    tier: str = "full",
    fast_retries: int | None = None,
) -> ConsensusResult:
    """Runs the Hybrid Consensus Engine pipeline:

        if tier == "fast":
            runs single-provider cascade (Groq -> NVIDIA -> Gemma)
        else (tier == "full"):
            query Groq + NVIDIA Nemotron + OpenRouter-hosted Gemma in parallel
              -> agreement_detection
              -> contradiction_detection
              -> answer_ranking
              -> confidence_scoring
              -> response_synthesis
              -> Final Answer

    Raises RuntimeError only if all three providers fail."""
    if tier == "fast":
        return _query_fast_tier(prompt, temperature, max_tokens, fast_retries)

    answers = _query_all_models(prompt, temperature, max_tokens)
    ok_answers = [a for a in answers if a.ok]

    if not ok_answers:
        errors = " | ".join(f"{a.name}: {a.error}" for a in answers)
        raise RuntimeError(f"All model providers failed (Groq, NVIDIA Nemotron, Gemma). {errors}")

    sim_matrix, agreement_score = agreement_detection(ok_answers)
    contradictions = contradiction_detection(ok_answers, sim_matrix)
    ranked = answer_ranking(ok_answers, sim_matrix)
    confidence = confidence_scoring(agreement_score, ranked, total_providers=len(_PROVIDERS), contradictions=contradictions)
    final_answer, synthesis_notes = response_synthesis(ranked, contradictions)

    return ConsensusResult(
        answer=final_answer,
        responses=answers,
        ranking=[r.answer.name for r in ranked],
        agreement_score=round(agreement_score, 3),
        contradictions=contradictions,
        confidence=confidence,
        models_used=[a.name for a in ok_answers],
        synthesis_notes=synthesis_notes,
    )


def get_consensus_json(
    prompt: str,
    *,
    temperature: float = 0.7,
    max_tokens: int = 2048,
    tier: str = "full",
    fast_retries: int | None = None,
) -> dict:
    """Same as get_consensus(), but parses the winning answer as JSON (after
    stripping ```json code fences, since every provider here occasionally
    adds them anyway) and attaches consensus metadata under a "_consensus"
    key so callers can surface it without colliding with the model's own
    JSON fields.

    Some models occasionally add a conversational preamble/postamble around
    the JSON despite being told not to (e.g. "Here's the analysis:\n{...}")
    - a bare json.loads() on that raises "Expecting value: line 1 column 1
    (char 0)", which is unhelpful and was showing up as a raw crash message
    in the UI. This extracts the {...} substring as a fallback before
    giving up, and raises a clear, specific error (with the actual raw text
    included) only if that also fails - callers already wrap this in their
    own try/except with safe defaults, so a clear message here matters more
    than the exception type."""
    options = {"fast_retries": fast_retries} if fast_retries is not None else {}
    result = get_consensus(prompt, temperature=temperature, max_tokens=max_tokens, tier=tier, **options)
    text = result.answer.replace("```json", "").replace("```", "").strip()

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start != -1 and end != -1 and end > start:
            try:
                parsed = json.loads(text[start : end + 1])
            except json.JSONDecodeError as e:
                raise ValueError(
                    f"Consensus answer was not valid JSON even after extraction attempt: {e}. "
                    f"Raw answer (first 200 chars): {text[:200]!r}"
                ) from e
        else:
            raise ValueError(
                f"Consensus answer contained no JSON object. Raw answer (first 200 chars): {text[:200]!r}"
            )

    if isinstance(parsed, dict):
        parsed["_consensus"] = result.to_meta_dict()
    return parsed