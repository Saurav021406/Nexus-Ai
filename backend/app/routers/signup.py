import asyncio
import re
from typing import Literal

import httpx
from fastapi import APIRouter, Query, Request

from app.services.rate_limiter import check_and_record

router = APIRouter(prefix="/signup", tags=["signup"])

_DNS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_EMAIL_DOMAIN = re.compile(rf"{_DNS_LABEL}(?:\.{_DNS_LABEL})+", re.ASCII | re.IGNORECASE)
DomainStatus = Literal["accepts_mail", "invalid", "unknown"]


async def _dns_records(client: httpx.AsyncClient, domain: str, record_type: int) -> list[str] | None:
    response = await client.get(
        "https://dns.google/resolve",
        params={"name": domain, "type": record_type, "edns_client_subnet": "0.0.0.0/0"},
    )
    response.raise_for_status()
    result = response.json()
    if result.get("Status") == 3:  # NXDOMAIN
        return None
    if result.get("Status") != 0 or result.get("TC"):
        raise ValueError("DNS lookup did not complete")
    return [
        record["data"] for record in result.get("Answer", [])
        if record.get("type") == record_type and record.get("data")
    ]


async def email_domain_status(domain: str) -> DomainStatus:
    if len(domain) > 253 or not _EMAIL_DOMAIN.fullmatch(domain):
        return "invalid"

    async with httpx.AsyncClient(timeout=1.2) as client:
        try:
            mx = await _dns_records(client, domain, 15)
        except (httpx.HTTPError, ValueError):
            return "unknown"
        if mx is None:
            return "invalid"
        if mx:
            # A null MX explicitly declares that the domain does not accept mail.
            return "accepts_mail" if any(record.split()[-1] != "." for record in mx) else "invalid"

        # SMTP can use the domain's address records if no MX records exist.
        fallback = await asyncio.gather(
            _dns_records(client, domain, 1),
            _dns_records(client, domain, 28),
            return_exceptions=True,
        )
        if any(isinstance(records, list) and records for records in fallback):
            return "accepts_mail"
        return "unknown" if any(isinstance(records, Exception) for records in fallback) else "invalid"


@router.get("/email-domain")
async def check_email_domain(request: Request, domain: str = Query(min_length=1, max_length=253)) -> dict[str, DomainStatus]:
    """Check the domain without receiving the user's mailbox or account information."""
    client = request.client.host if request.client else "unknown"
    check_and_record("all-clients", "signup_email_domain_total", max_requests=240, window_seconds=60)
    check_and_record(client, "signup_email_domain", max_requests=30, window_seconds=60)
    return {"status": await email_domain_status(domain.lower())}
