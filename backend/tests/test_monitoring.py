from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.routers.monitoring as monitoring_router
from app.services import monitoring

app = FastAPI()
app.include_router(monitoring_router.router)


class FakeUser:
    id = "user-1"


@pytest.fixture(autouse=True)
def _auth_override():
    app.dependency_overrides[monitoring_router.get_current_user] = lambda: FakeUser()
    yield
    app.dependency_overrides.clear()


def test_preview_is_scoped_to_the_authenticated_user(monkeypatch):
    observed = {}

    def fake_read_metric(table_name, metric_column, user_id):
        observed.update(table_name=table_name, metric_column=metric_column, user_id=user_id)
        return 1250.5

    monkeypatch.setattr(monitoring_router.monitoring, "read_metric_value", fake_read_metric)
    response = TestClient(app).post(
        "/monitoring/preview",
        json={"source_table": "user_kpis", "metric_column": "monthly_revenue"},
    )

    assert response.status_code == 200
    assert response.json() == {"current_value": 1250.5}
    assert observed == {
        "table_name": "user_kpis",
        "metric_column": "monthly_revenue",
        "user_id": FakeUser.id,
    }


def test_create_monitor_saves_rule_and_evaluates_initial_value(monkeypatch):
    recorded = {}

    def fake_read_metric(table_name, metric_column, user_id):
        return 120

    def fake_create_rule(user_id, rule):
        recorded.update(rule)
        return {"id": "rule-1", **rule, "user_id": user_id, "is_triggered": False}

    def fake_evaluate_rule(rule, value):
        recorded["initial_value"] = value
        return {**rule, "last_value": value, "is_triggered": value >= rule["threshold"]}

    monkeypatch.setattr(monitoring_router.monitoring, "read_metric_value", fake_read_metric)
    monkeypatch.setattr(monitoring_router.monitoring, "create_rule", fake_create_rule)
    monkeypatch.setattr(monitoring_router.monitoring, "evaluate_rule", fake_evaluate_rule)

    response = TestClient(app).post(
        "/monitoring/rules",
        json={
            "name": "High revenue",
            "source_table": "user_kpis",
            "metric_column": "revenue",
            "comparison": "above",
            "threshold": 100,
        },
    )

    assert response.status_code == 200
    assert response.json()["rule"]["last_value"] == 120
    assert response.json()["rule"]["is_triggered"] is True
    assert recorded["initial_value"] == 120


def test_monitor_source_requires_safe_postgres_identifiers():
    with pytest.raises(ValueError, match="simple PostgreSQL"):
        monitoring.read_metric_value("user_kpis;drop_table", "revenue", FakeUser.id)


def test_monitor_source_explains_missing_table_in_api_schema(monkeypatch):
    class MissingTableError(Exception):
        code = "PGRST205"

    class MissingTableQuery:
        def select(self, *_args):
            return self

        def eq(self, *_args):
            return self

        def limit(self, *_args):
            return self

        def execute(self):
            raise MissingTableError("table is not in the schema cache")

    class MissingTableClient:
        def table(self, _table):
            return MissingTableQuery()

    monkeypatch.setattr(monitoring, "supabase_admin", MissingTableClient())
    with pytest.raises(ValueError, match="API schema cache"):
        monitoring.read_metric_value("monitoring_demo_kpi", "monthly_revenue", FakeUser.id)


def test_email_alert_requires_smtp_configuration(monkeypatch):
    for field in ("smtp_host", "smtp_username", "smtp_password", "smtp_from_email"):
        monkeypatch.setattr(monitoring_router.settings, field, "")

    response = TestClient(app).post(
        "/monitoring/rules",
        json={
            "name": "High revenue",
            "source_table": "user_kpis",
            "metric_column": "revenue",
            "comparison": "above",
            "threshold": 100,
            "email_enabled": True,
        },
    )

    assert response.status_code == 503
    assert "Email alerts are not configured" in response.json()["detail"]


def test_email_alert_uses_authenticated_account_address_and_starttls(monkeypatch):
    sent = {}

    class FakeSMTP:
        def __init__(self, host, port, timeout):
            sent.update(host=host, port=port, timeout=timeout)

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def ehlo(self):
            sent["ehlo"] = sent.get("ehlo", 0) + 1

        def starttls(self, context):
            sent["tls_context"] = context

        def login(self, username, password):
            sent["login"] = (username, password)

        def send_message(self, message):
            sent["message"] = message

    monkeypatch.setattr(
        monitoring,
        "supabase_admin",
        SimpleNamespace(
            auth=SimpleNamespace(
                admin=SimpleNamespace(
                    get_user_by_id=lambda user_id: SimpleNamespace(
                        user=SimpleNamespace(email="user@example.com")
                    )
                )
            )
        ),
    )
    monkeypatch.setattr(monitoring.settings, "smtp_host", "smtp.example.com")
    monkeypatch.setattr(monitoring.settings, "smtp_port", 587)
    monkeypatch.setattr(monitoring.settings, "smtp_username", "smtp-user")
    monkeypatch.setattr(monitoring.settings, "smtp_password", "smtp-password")
    monkeypatch.setattr(monitoring.settings, "smtp_from_email", "alerts@example.com")
    monkeypatch.setattr(monitoring.smtplib, "SMTP", FakeSMTP)

    monitoring._send_alert_email(FakeUser.id, "High revenue", "Threshold crossed.", "alert-1")

    assert sent["host"] == "smtp.example.com"
    assert sent["port"] == 587
    assert sent["timeout"] == 10
    assert sent["ehlo"] == 2
    assert sent["message"]["To"] == "user@example.com"
    assert sent["message"]["Subject"] == "Nexus AI alert: High revenue"
    assert sent["login"] == ("smtp-user", "smtp-password")


def test_resend_alert_uses_account_email_and_alert_id(monkeypatch):
    sent = {}
    lookup = SimpleNamespace(get_user_by_id=lambda user_id: SimpleNamespace(user=SimpleNamespace(email="user@example.com")))
    monkeypatch.setattr(monitoring, "supabase_admin", SimpleNamespace(auth=SimpleNamespace(admin=lookup)))
    monkeypatch.setattr(monitoring.settings, "resend_api_key", "test-key")
    monkeypatch.setattr(monitoring.settings, "resend_from_email", "alerts@example.com")

    def post(url, **options):
        sent.update(url=url, **options)
        return SimpleNamespace(raise_for_status=lambda: None)

    monkeypatch.setattr(monitoring.httpx, "post", post)
    monitoring._send_alert_email(FakeUser.id, "High revenue", "Threshold crossed.", "alert-1")
    assert sent["url"] == "https://api.resend.com/emails"
    assert sent["headers"]["Idempotency-Key"] == "nexus-monitoring-alert-1"
    assert sent["json"] == {
        "from": "alerts@example.com", "to": ["user@example.com"],
        "subject": "Nexus AI alert: High revenue", "text": "Threshold crossed.",
    }


def test_monitoring_sends_email_only_for_an_alert_returned_by_the_transaction(monkeypatch):
    sent = []
    saved = []
    evaluations = []
    rule = {"id": "rule-1", "user_id": FakeUser.id, "name": "High revenue"}
    alert = {
        "id": "alert-1", "user_id": FakeUser.id, "rule_name": "High revenue",
        "message": "Threshold crossed.", "email_status": "pending",
    }

    class FakeSupabase:
        def rpc(self, name, arguments):
            assert name == "record_monitoring_evaluation"
            assert arguments["p_user_id"] == FakeUser.id
            assert arguments["p_rule_id"] == rule["id"]
            assert arguments["p_checked_at"]
            evaluations.append(arguments["p_value"])
            return SimpleNamespace(execute=lambda: SimpleNamespace(data={
                "rule": {**rule, "last_value": arguments["p_value"], "is_triggered": True},
                "alert": alert if len(evaluations) == 1 else None,
            }))

        def table(self, name):
            assert name == monitoring.ALERTS_TABLE
            return self

        def update(self, payload):
            saved.append(payload)
            return self

        def eq(self, *_args):
            return self

        def execute(self):
            return SimpleNamespace(data=saved)

    monkeypatch.setattr(monitoring, "supabase_admin", FakeSupabase())
    monkeypatch.setattr(monitoring, "_send_alert_email", lambda *args: sent.append(args))

    assert monitoring.evaluate_rule(rule, 120)["is_triggered"] is True
    assert monitoring.evaluate_rule(rule, 130)["last_value"] == 130

    assert evaluations == [120, 130]
    assert sent == [(FakeUser.id, "High revenue", "Threshold crossed.", "alert-1")]
    assert saved == [{"email_status": "sent"}]
