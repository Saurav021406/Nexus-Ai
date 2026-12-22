"""Check that a staged Clerk migration preserves Supabase user identities."""

import json
import os
import sys
from collections import Counter

import httpx

from app.supabase_client import supabase_admin


def verify_mapping(clerk_users, supabase_users):
    expected = {str(user.id): user for user in supabase_users}
    linked = Counter()
    unknown = 0
    mismatches = 0
    for record in clerk_users:
        external_id = record.get("external_id")
        if not external_id:
            continue
        original = expected.get(external_id)
        if original is None:
            unknown += 1
            continue
        linked[external_id] += 1
        if not original.email_confirmed_at or not original.email:
            continue
        primary_id = record.get("primary_email_address_id")
        primary = next((email for email in record.get("email_addresses", []) if email.get("id") == primary_id), {})
        clerk_email = primary.get("email_address") or ""
        if (clerk_email.casefold() != original.email.casefold() or
                (primary.get("verification") or {}).get("status") != "verified"):
            mismatches += 1
    return {
        "existing_accounts": len(expected),
        "mapped_accounts": len(linked),
        "missing_mappings": len(expected) - len(linked),
        "duplicate_mappings": sum(count > 1 for count in linked.values()),
        "unknown_external_ids": unknown,
        "verified_email_mismatches": mismatches,
    }


def main():
    secret = os.environ.get("CLERK_SECRET_KEY")
    if not secret:
        print("Set CLERK_SECRET_KEY for the intended staging application.", file=sys.stderr)
        return 2

    try:
        existing = []
        for page in range(1, 10001):
            batch = supabase_admin.auth.admin.list_users(page=page, per_page=100)
            existing.extend(batch)
            if len(batch) < 100:
                break
        else:
            raise RuntimeError("Supabase pagination did not finish")

        staged = []
        with httpx.Client(
            base_url="https://api.clerk.com/v1",
            headers={"Authorization": f"Bearer {secret}"},
            timeout=15,
        ) as client:
            for offset in range(0, 1000000, 100):
                response = client.get("/users", params={"limit": 100, "offset": offset})
                response.raise_for_status()
                payload = response.json()
                clerk_page = payload.get("data") if isinstance(payload, dict) else payload
                if not isinstance(clerk_page, list):
                    raise RuntimeError("Unexpected Clerk user list")
                staged.extend(clerk_page)
                if len(clerk_page) < 100:
                    break
            else:
                raise RuntimeError("Clerk pagination did not finish")

        report = verify_mapping(staged, existing)
    except Exception as error:
        print(f"Mapping verification failed ({type(error).__name__}).", file=sys.stderr)
        return 2

    print(json.dumps(report, indent=2))
    return int(any(value for name, value in report.items() if name not in {"existing_accounts", "mapped_accounts"}))


if __name__ == "__main__":
    sys.exit(main())
