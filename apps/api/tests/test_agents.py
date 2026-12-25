"""Agent accounts: token auth, editor-level access, no approvals."""
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from apps.api.middleware.auth import get_current_user
from apps.api.models.project import ProjectRole
from apps.api.models.user import UserStatus
from apps.api.routers import agents, approvals, comments, projects
from apps.api.schemas.agent import AgentName
from apps.api.schemas.comment import CommentCreate
from apps.api.schemas.project import ProjectCreate
from apps.api.schemas.approval import ApprovalCreate
from apps.api.services import agent_service
from apps.api.services.permissions import require_project_role


def _agent(**kw):
    return SimpleNamespace(
        id=uuid.uuid4(), name="Agent", is_agent=True, is_superadmin=False,
        status=UserStatus.active, deleted_at=None, **kw,
    )


def _bearer(token):
    return SimpleNamespace(credentials=token)


def test_agent_token_resolves_to_its_account():
    agent = _agent()
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = agent

    assert get_current_user(MagicMock(), _bearer("ffd_secret"), db) is agent


def test_unknown_agent_token_is_rejected():
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None

    with pytest.raises(HTTPException) as exc:
        get_current_user(MagicMock(), _bearer("ffd_wrong"), db)
    assert exc.value.status_code == 401


def test_deactivated_agent_token_is_rejected():
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = _agent()
    db.query.return_value.filter.return_value.first.return_value.status = UserStatus.deactivated

    assert agent_service.user_for_api_token(db, "ffd_secret") is None


def test_agent_is_editor_on_every_project_but_never_owner():
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = None  # not a member
    agent = _agent()

    member = require_project_role(db, uuid.uuid4(), agent, ProjectRole.editor)
    assert member.role == ProjectRole.editor
    with pytest.raises(HTTPException) as exc:
        require_project_role(db, uuid.uuid4(), agent, ProjectRole.owner)
    assert exc.value.status_code == 403


@pytest.mark.parametrize("route", [approvals.approve_asset, approvals.reject_asset])
def test_agent_cannot_approve_or_reject(route):
    body = ApprovalCreate(version_id=uuid.uuid4())
    with pytest.raises(HTTPException) as exc:
        route(uuid.uuid4(), body, MagicMock(), _agent())
    assert exc.value.status_code == 403


@pytest.mark.parametrize("call", [
    lambda agent: projects.create_project(ProjectCreate(name="Mine"), MagicMock(), agent),
    lambda agent: projects.get_or_create_quick_share_project(MagicMock(), agent),
])
def test_agent_cannot_create_a_project_and_become_its_owner(call):
    with pytest.raises(HTTPException) as exc:
        call(_agent())
    assert exc.value.status_code == 403


def test_each_connection_is_a_new_agent_login_with_its_token_stored_as_a_hash():
    db = MagicMock()
    first = agents.connect_agent(db, SimpleNamespace(id=uuid.uuid4()))
    second = agents.connect_agent(db, SimpleNamespace(id=uuid.uuid4()))

    added = [c.args[0] for c in db.add.call_args_list]
    assert [(a.name, a.avatar_url, a.is_agent) for a in added] == [("Agent", "/agents/agent.svg", True)] * 2
    assert added[0].email != added[1].email
    assert first.token.startswith("ffd_") and first.token != second.token
    assert added[0].api_token_hash == agent_service.hash_token(first.token)
    assert added[0].password_hash is None


def test_login_names_the_agent_after_its_machine():
    agent = _agent(created_at=datetime.now(timezone.utc))
    resp = agents.name_agent(AgentName(name="devbox"), MagicMock(), agent)
    assert resp.name == agent.name == "devbox"

    with pytest.raises(HTTPException) as exc:
        agents.name_agent(AgentName(name="x"), MagicMock(), SimpleNamespace(is_agent=False))
    assert exc.value.status_code == 403


def test_removing_an_agent_revokes_its_token():
    agent = _agent(api_token_hash="abc")
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = agent

    agents.remove_agent(agent.id, db, SimpleNamespace(id=uuid.uuid4()))

    assert agent.api_token_hash is None
    assert agent.deleted_at is not None


def test_general_agent_note_is_accepted_but_saved_as_deleted(monkeypatch):
    for helper in ("_get_asset", "_require_can_comment", "_get_active_version", "_build_comment_response"):
        monkeypatch.setattr(comments, helper, MagicMock())
    db = MagicMock()

    for timecode, hidden in ((None, True), (2.0, False)):
        body = CommentCreate(version_id=uuid.uuid4(), body="v12: what changed", timecode_start=timecode)
        comments.create_comment(uuid.uuid4(), body, db, _agent())
        assert (db.add.call_args.args[0].deleted_at is not None) is hidden


def test_cli_files_ship_where_the_router_serves_them():
    assert (agents._CLI_DIR / "ffd.py").is_file()
    assert (agents._CLI_DIR / "skills" / "freeframed-review" / "SKILL.md").is_file()
