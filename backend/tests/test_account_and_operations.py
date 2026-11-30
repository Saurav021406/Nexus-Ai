import base64
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from app import deps
from app.deps import get_current_user
from app.routers import account, operations
from app.services import rate_limiter


def client_for(user=None):
    app = FastAPI()
    app.include_router(account.router)
    app.include_router(operations.router)
    if user is not None:
        def test_auth(request: Request):
            request.state.authentication_methods = getattr(user, 'authentication_methods', None)
            return user
        app.dependency_overrides[get_current_user] = test_auth
    return TestClient(app)


@pytest.mark.parametrize(
    ('factor_status', 'assurance', 'expected_status'),
    [('verified', 'aal1', 403), ('verified', 'aal2', 200), ('unverified', 'aal1', 200)],
)
def test_workspace_api_requires_second_factor_for_enrolled_users(monkeypatch, factor_status, assurance, expected_status):
    user = SimpleNamespace(id='test-owner', app_metadata={}, factors=[SimpleNamespace(status=factor_status)])
    auth = Mock()
    auth.get_user.return_value = SimpleNamespace(user=user)
    monkeypatch.setattr(deps, 'supabase_anon', SimpleNamespace(auth=auth))
    app = FastAPI()

    @app.get('/workspace')
    def workspace(owner=Depends(get_current_user)):
        return {'user': owner.id}

    claims = base64.urlsafe_b64encode(json.dumps({'aal': assurance}).encode()).decode().rstrip('=')
    token = f'header.{claims}.signature'
    with TestClient(app) as client:
        assert client.get('/workspace', headers={'Authorization': f'Bearer {token}'}).status_code == expected_status
    auth.get_user.assert_called_once_with(token)


def test_admin_mfa_requires_enrollment_when_configured(monkeypatch):
    monkeypatch.setattr(deps.settings, 'nexus_require_admin_mfa', True)
    user = SimpleNamespace(id='test-admin', app_metadata={'nexus_role': 'admin'}, factors=[])
    auth = Mock()
    auth.get_user.return_value = SimpleNamespace(user=user)
    monkeypatch.setattr(deps, 'supabase_anon', SimpleNamespace(auth=auth))
    with client_for() as client:
        response = client.get('/operations/summary', headers={'Authorization': 'Bearer test-session'})
    assert response.status_code == 403
    assert 'Set up two-factor authentication' in response.json()['detail']


def test_delete_requires_authenticated_recent_owner_and_confirmation(monkeypatch):
    delete = Mock()
    monkeypatch.setattr(account, '_delete_owned_account', delete)
    user = SimpleNamespace(id='test-owner', last_sign_in_at=datetime.now(timezone.utc), app_metadata={})

    with client_for() as client:
        assert client.request('DELETE', '/account', json={'confirmation': 'DELETE'}).status_code == 401
    with client_for(user) as client:
        assert client.request('DELETE', '/account', json={'confirmation': 'cancel'}).status_code == 422
        assert client.request('DELETE', '/account', json={'confirmation': 'DELETE', 'user_id': 'someone-else'}).status_code == 422
        delete.assert_not_called()

    rate_limiter.reset_all()
    user.authentication_methods = [{
        'method': 'password', 'timestamp': int((datetime.now(timezone.utc) - timedelta(minutes=20)).timestamp()),
    }]
    with client_for(user) as client:
        assert client.request('DELETE', '/account', json={'confirmation': 'DELETE'}).status_code == 403
        delete.assert_not_called()
        user.app_metadata = {'nexus_deletion_pending': True}
        assert client.request('DELETE', '/account', json={'confirmation': 'DELETE'}).status_code == 204
        delete.assert_called_once_with(user)


def test_recent_session_authentication_allows_deletion(monkeypatch):
    monkeypatch.setattr(account, '_delete_owned_account', Mock())
    user = SimpleNamespace(
        id='fresh-session-user', app_metadata={},
        authentication_methods=[{'method': 'password', 'timestamp': int(datetime.now(timezone.utc).timestamp())}],
    )
    rate_limiter.reset_all()
    with client_for(user) as client:
        assert client.request('DELETE', '/account', json={'confirmation': 'DELETE'}).status_code == 204


def test_missing_migration_prevents_any_account_or_storage_mutation(monkeypatch):
    backend = Mock()
    backend.rpc.return_value.execute.return_value.data = False
    monkeypatch.setattr(account, 'supabase_admin', backend)
    with pytest.raises(RuntimeError, match='schema is unavailable'):
        account._delete_owned_account(SimpleNamespace(id='test-owner'))
    backend.auth.admin.update_user_by_id.assert_not_called()
    backend.auth.admin.delete_user.assert_not_called()
    backend.storage.from_.assert_not_called()


def test_account_deletes_only_owner_prefix_before_auth(monkeypatch):
    backend = Mock()
    backend.rpc.return_value.execute.return_value.data = True
    backend.storage.from_.return_value.list.side_effect = [
        [{'id': 'doc-1', 'name': 'source.csv'}],
        [],
    ]
    monkeypatch.setattr(account, 'supabase_admin', backend)
    account._delete_owned_account(SimpleNamespace(id='test-owner', app_metadata={'nexus_role': 'analyst'}))

    backend.auth.admin.update_user_by_id.assert_called_once_with(
        'test-owner', {'app_metadata': {'nexus_role': 'analyst', 'nexus_deletion_pending': True}},
    )
    backend.storage.from_.assert_called_once_with('datasets')
    backend.storage.from_.return_value.remove.assert_called_once_with(['test-owner/source.csv'])
    backend.auth.admin.delete_user.assert_called_once_with('test-owner')
    operations_called = [call[0] for call in backend.mock_calls]
    assert operations_called.index('storage.from_().remove') < operations_called.index('auth.admin.delete_user')


def test_operations_require_admin_and_client_payload_is_allowlisted(monkeypatch):
    record = Mock()
    backend = Mock()
    backend.rpc.return_value.execute.return_value.data = [{'kind': 'view', 'area': 'upload', 'events': 3}]
    monkeypatch.setattr(operations, 'record_event', record)
    monkeypatch.setattr(operations, 'supabase_admin', backend)
    with client_for(SimpleNamespace(id='viewer', app_metadata={'nexus_role': 'viewer'})) as client:
        assert client.get('/operations/summary').status_code == 403
        assert client.post('/operations/views', json={'area': 'upload'}).status_code == 204
    with client_for(SimpleNamespace(id='admin', app_metadata={'nexus_role': 'admin'})) as client:
        assert client.get('/operations/summary').json()['events'][0]['events'] == 3
    with client_for() as client:
        assert client.post('/operations/client-errors', json={'area': 'auth', 'message': 'private'}).status_code == 422
        assert client.post('/operations/client-errors', json={'area': 'auth'}).status_code == 204
    assert [call.args for call in record.call_args_list] == [('view', 'upload'), ('client_error', 'auth')]


def test_rate_limit_returns_retry_after_and_expires_old_entries(monkeypatch):
    clock = SimpleNamespace(monotonic=lambda: 100.0)
    monkeypatch.setattr(rate_limiter, 'time', clock)
    rate_limiter.check_and_record('first', 'bucket', 1, 60)
    with pytest.raises(HTTPException) as rejected:
        rate_limiter.check_and_record('first', 'bucket', 1, 60)
    assert rejected.value.status_code == 429
    assert int(rejected.value.headers['Retry-After']) > 0
    clock.monotonic = lambda: 161.0
    rate_limiter.check_and_record('second', 'bucket', 1, 60)
    assert ('first', 'bucket') not in rate_limiter._requests
