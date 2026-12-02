"""Store server-generated AutoML models in the private datasets bucket."""

import hmac
import logging
import pickle
import time
import uuid
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.services.datasets import BUCKET_NAME
from app.supabase_client import supabase_admin

logger = logging.getLogger(__name__)
_SIGNATURE_BYTES = 32
_EXPIRATION_BYTES = 8


def _signature(path: str, body: bytes | memoryview) -> bytes:
    signer = hmac.new(settings.nexus_model_storage_secret.encode(), digestmod="sha256")
    signer.update(f"nexus-trained-model-v1\0{path}\0".encode())
    signer.update(body)
    return signer.digest()


def _prune_old_artifacts(bucket, prefix: str) -> None:
    # Models are only served for their signed prediction window. Keep cleanup
    # independent so a transient Storage failure can't block a new training run.
    try:
        entries = bucket.list(prefix, {"limit": 100, "sortBy": {"column": "created_at", "order": "asc"}})
        cutoff = datetime.now(timezone.utc) - timedelta(days=1)
        expired = [
            f"{prefix}/{uuid.UUID(entry['name'])}"
            for entry in entries
            if entry.get("id") and entry.get("created_at") and datetime.fromisoformat(entry["created_at"]) < cutoff
        ]
        if expired:
            bucket.remove(expired)
    except Exception:
        logger.warning("Could not prune expired AutoML models")


def save_trained_model(model_id: str, entry: dict) -> None:
    if len(settings.nexus_model_storage_secret) < 32:
        raise RuntimeError("Set a random NEXUS_MODEL_STORAGE_SECRET of at least 32 characters on Vercel.")
    bucket = supabase_admin.storage.from_(BUCKET_NAME)
    prefix = f"{entry['user_id']}/trained-models"
    path = f"{prefix}/{model_id}"
    body = int(entry["expires_at"]).to_bytes(_EXPIRATION_BYTES, "big") + pickle.dumps(entry, protocol=pickle.HIGHEST_PROTOCOL)
    _prune_old_artifacts(bucket, prefix)
    bucket.upload(path, _signature(path, body) + body, {"content-type": "application/octet-stream"})


def load_trained_model(model_id: str, user_id: str) -> dict | None:
    if len(settings.nexus_model_storage_secret) < 32:
        return None
    try:
        model_id = str(uuid.UUID(model_id))
        path = f"{user_id}/trained-models/{model_id}"
        serialized = supabase_admin.storage.from_(BUCKET_NAME).download(path)
    except Exception:
        return None
    if len(serialized) <= _SIGNATURE_BYTES + _EXPIRATION_BYTES:
        return None
    signature = serialized[:_SIGNATURE_BYTES]
    body = memoryview(serialized)[_SIGNATURE_BYTES:]
    # Deserialization is only safe after verifying both the private server's
    # signature and the expected owner/model path. Browser uploads use another prefix.
    if not hmac.compare_digest(signature, _signature(path, body)):
        return None
    if int.from_bytes(body[:_EXPIRATION_BYTES], "big") < time.time():
        return None
    try:
        entry = pickle.loads(body[_EXPIRATION_BYTES:])
    except Exception:
        logger.warning("Could not load a signed AutoML model from this deployment")
        return None
    return entry if entry["user_id"] == user_id else None
