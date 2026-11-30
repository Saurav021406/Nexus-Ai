import asyncio

import httpx
import pytest

from app.routers import signup


@pytest.mark.parametrize(
    ("domain", "answers", "status"),
    [
        ("company.test", {15: (0, ["10 mx.company.test."])}, "accepts_mail"),
        ("company.test", {15: (3, [])}, "invalid"),
        ("company.test", {15: (0, ["0 ."])}, "invalid"),
        ("company.test", {15: (0, []), 1: (0, []), 28: (0, ["2001:db8::1"])}, "accepts_mail"),
        ("company.test", {15: (0, []), 1: (0, []), 28: (0, [])}, "invalid"),
        ("company.test", {15: (2, [])}, "unknown"),
        ("bad..domain.test", {}, "invalid"),
    ],
)
def test_signup_domain_status(monkeypatch, domain, answers, status):
    requested_types = []

    def reply(request):
        assert request.url.params["name"] == domain
        record_type = int(request.url.params["type"])
        requested_types.append(record_type)
        response_code, records = answers[record_type]
        return httpx.Response(200, json={
            "Status": response_code,
            "Answer": [{"type": record_type, "data": record} for record in records],
        })

    client_factory = httpx.AsyncClient
    transport = httpx.MockTransport(reply)
    monkeypatch.setattr(signup.httpx, "AsyncClient", lambda **kwargs: client_factory(transport=transport, **kwargs))

    assert asyncio.run(signup.email_domain_status(domain)) == status
    assert sorted(requested_types) == sorted(answers)
