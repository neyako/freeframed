"""Executable repository invariants converted from unstructured prose rules.

Each test enforces an invariant that previously lived only in AGENTS.md / docs.
When a check fails, the assertion explains the exact invariant and how to fix it.
"""
from __future__ import annotations

import ast
import configparser
import importlib.util
import inspect
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
import sqlalchemy as sa
import yaml
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
from fastapi.routing import APIRoute
from pydantic import ValidationError

from apps.api.database import Base
from apps.api.main import app
import apps.api.models  # noqa: F401 — ensure all ORM tables are registered
from apps.api.models.project import ProjectRole
from apps.api.models.share import ShareLink, SharePermission
from apps.api.routers.setup import CreateSuperAdminRequest
from apps.api.schemas.auth import AcceptInviteRequest, ChangePasswordRequest, ResetPasswordRequest
from apps.api.schemas.comment import AuthorInfo, GuestAuthorInfo
from apps.api.tasks.celery_app import celery_app

REPO_ROOT = Path(__file__).resolve().parents[3]
API_DIR = REPO_ROOT / "apps" / "api"
PACKAGES_DIR = REPO_ROOT / "packages"
CLI_DIR = REPO_ROOT / "apps" / "cli"
_PRUNE_DIRS = {".git", "node_modules", ".next", ".venv", "__pycache__"}


def _walk_files(root: Path):
    """Yield files under root while pruning heavy/non-repo directories in-place."""
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in _PRUNE_DIRS)
        base = Path(dirpath)
        for name in sorted(filenames):
            yield base / name


def _load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ── 1. Soft delete everywhere ──────────────────────────────────────────────────

def _soft_deletable_model_names() -> set[str]:
    return {
        mapper.class_.__name__
        for mapper in Base.registry.mappers
        if "deleted_at" in mapper.local_table.columns
    }


def _enclosing_statement_source(source: str, tree: ast.AST, target_lineno: int) -> str:
    """Return the enclosing statement plus two preceding comment lines."""
    lines = source.splitlines()
    best: ast.stmt | None = None
    for node in ast.walk(tree):
        if isinstance(node, ast.stmt) and hasattr(node, "lineno") and hasattr(node, "end_lineno"):
            if node.lineno <= target_lineno <= (node.end_lineno or node.lineno):
                if best is None or (node.end_lineno - node.lineno) <= (best.end_lineno - best.lineno):
                    best = node
    start = max(0, (best.lineno if best else target_lineno) - 3)
    end = min(len(lines), ((best.end_lineno or best.lineno) + 2) if best else target_lineno + 10)
    return "\n".join(lines[start:end])


def _query_target_models(node: ast.Call, soft_models: set[str]) -> list[str]:
    """Return deduplicated soft-deletable model names referenced directly as `db.query(...)` args."""
    found: list[str] = []
    for arg in node.args:
        name = (
            arg.id if isinstance(arg, ast.Name) and arg.id in soft_models
            else arg.value.id if isinstance(arg, ast.Attribute) and isinstance(arg.value, ast.Name) and arg.value.id in soft_models
            else None
        )
        if name and name not in found:
            found.append(name)
    return found


def test_soft_delete_queries_filter_deleted_at():
    """Every db.query(<SoftDeletableModel>) in routers/services must filter deleted_at
    unless explicitly opted out with `# allow-soft-deleted: <reason>`."""
    soft_models = _soft_deletable_model_names()
    assert soft_models, "Expected soft-deletable ORM models"

    violations: list[str] = []
    for folder in (API_DIR / "routers", API_DIR / "services"):
        for path in sorted(folder.glob("*.py")):
            source = path.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=str(path))
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "query":
                    targets = _query_target_models(node, soft_models)
                    if not targets:
                        continue
                    snippet = _enclosing_statement_source(source, tree, node.lineno)
                    if "deleted_at" not in snippet and "allow-soft-deleted" not in snippet:
                        violations.append(f"{path.relative_to(REPO_ROOT)}:{node.lineno} queries {', '.join(targets)} without deleted_at filter")

    assert not violations, (
        "Soft-delete filter missing (add `.filter(<Model>.deleted_at.is_(None))` or `# allow-soft-deleted: <reason>`):\n"
        + "\n".join(violations)
    )


# ── 2. Timezone-aware datetimes everywhere ─────────────────────────────────────

def test_all_datetime_columns_are_timezone_aware():
    """All SQLAlchemy DateTime columns must specify timezone=True."""
    naive_cols = [
        f"{table.name}.{col.name}"
        for table in Base.metadata.tables.values()
        for col in table.columns
        if isinstance(col.type, sa.DateTime) and not col.type.timezone
    ]
    assert not naive_cols, f"Naive DateTime columns found (use DateTime(timezone=True)): {naive_cols}"


def test_no_naive_utcnow_calls():
    """Compare against datetime.now(timezone.utc), never naive datetime.utcnow()."""
    violations: list[str] = []
    for root in (API_DIR, PACKAGES_DIR, CLI_DIR):
        for path in _walk_files(root):
            if path.suffix != ".py" or "tests" in path.parts or "alembic" in path.parts:
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "utcnow":
                    violations.append(f"{path.relative_to(REPO_ROOT)}:{node.lineno}")
    assert not violations, f"Naive utcnow() calls found (use datetime.now(timezone.utc)): {violations}"


# ── 3. Alembic single-head migration chain ─────────────────────────────────────

def test_alembic_has_single_head():
    """New migrations must chain onto the single current head (no unmerged branches)."""
    cfg = AlembicConfig(str(API_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(API_DIR / "alembic"))
    heads = ScriptDirectory.from_config(cfg).get_heads()
    assert len(heads) == 1, f"Expected exactly 1 Alembic head, found {len(heads)}: {heads}"


# ── 4. Celery tasks route only to consumed worker queues ───────────────────────

def _extract_worker_queues_from_supervisord() -> set[str]:
    parser = configparser.ConfigParser(interpolation=None)
    parser.read(REPO_ROOT / "deploy" / "allinone" / "supervisord.conf")
    queues: set[str] = set()
    for section in parser.sections():
        match = re.search(r"-Q\s+([^\s]+)", parser.get(section, "command", fallback=""))
        if match:
            queues.update(q.strip() for q in match.group(1).split(",") if q.strip())
    return queues


def _extract_worker_queues_from_dev_compose() -> set[str]:
    compose = yaml.safe_load((REPO_ROOT / "docker-compose.dev.yml").read_text(encoding="utf-8"))
    queues: set[str] = set()
    for svc in (compose.get("services") or {}).values():
        cmd = svc.get("command", "")
        cmd_str = " ".join(cmd) if isinstance(cmd, list) else str(cmd)
        match = re.search(r"-Q\s+([^\s]+)", cmd_str)
        if match:
            queues.update(q.strip() for q in match.group(1).split(",") if q.strip())
    return queues


def _routed_queue(task_name: str, opts: dict) -> str:
    routed = celery_app.amqp.router.route(opts, task_name)
    return routed["queue"].name if hasattr(routed["queue"], "name") else routed["queue"]


def test_every_celery_task_routes_to_a_consumed_queue():
    """The Celery worker consumes only the transcoding queue; unrouted tasks land in `default` and never run."""
    celery_app.loader.import_default_modules()
    aio_queues = _extract_worker_queues_from_supervisord()
    dev_queues = _extract_worker_queues_from_dev_compose()
    assert aio_queues == dev_queues, f"Worker queues diverge: allinone={aio_queues} vs dev={dev_queues}"
    assert "default" not in aio_queues, "Workers must not silently consume `default`"

    app_tasks = [(name, task) for name, task in sorted(celery_app.tasks.items()) if not name.startswith("celery.")]
    assert app_tasks, "Expected Celery loader to register application tasks from celery_app.conf.include"

    unrouted: list[str] = []
    for name, task in app_tasks:
        opts = {"queue": task.queue} if getattr(task, "queue", None) else {}
        queue = _routed_queue(name, opts)
        if queue not in aio_queues:
            unrouted.append(f"{name} -> {queue!r}")

    for sched_name, entry in (celery_app.conf.beat_schedule or {}).items():
        task_name = entry["task"]
        task = celery_app.tasks.get(task_name)
        opts = {"queue": task.queue} if task and getattr(task, "queue", None) else {}
        opts.update(entry.get("options") or {})
        queue = _routed_queue(task_name, opts)
        if queue not in aio_queues:
            unrouted.append(f"beat:{sched_name} ({task_name}) -> {queue!r}")

    assert not unrouted, f"Celery tasks routed to unconsumed queues (allowed: {sorted(aio_queues)}): {unrouted}"


# ── 5. Share-link security & schema invariants ─────────────────────────────────

def test_share_link_table_enforces_single_asset_or_folder_constraint():
    assert "ck_share_link_asset_or_folder" in {c.name for c in ShareLink.__table__.constraints}


def test_share_endpoints_security_invariants():
    """All /share/{token} endpoints must keep passwords out of query strings,
    validate the share session on sub-endpoints, and validate asset membership."""
    share_routes = [r for r in app.routes if isinstance(r, APIRoute) and r.path.startswith("/share/{token}")]
    assert share_routes, "Expected /share/{token} routes"

    for route in share_routes:
        query_param_names = {
            name for p in route.dependant.query_params for name in (p.name, getattr(p, "alias", None)) if name
        }
        assert "password" not in query_param_names, (
            f"{route.methods} {route.path} accepts `password` as a query parameter; use X-Share-Password header."
        )
        if route.path != "/share/{token}":
            src = inspect.getsource(route.endpoint)
            assert "validate_share_link_with_session" in src, (
                f"{route.methods} {route.path} must call validate_share_link_with_session"
            )
            param_names = {p.name for p in route.dependant.path_params} | query_param_names
            if "asset_id" in param_names or route.path.endswith(("/comments", "/comment")):
                assert "validate_asset_in_share" in src, (
                    f"{route.methods} {route.path} must call validate_asset_in_share"
                )


# ── 6. People/role model & account validation invariants ───────────────────────

def test_role_and_permission_enums_stay_minimal():
    assert {r.value for r in ProjectRole} == {"owner", "editor"}
    assert {p.value for p in SharePermission} == {"view", "comment"}


@pytest.mark.parametrize(
    ("schema_cls", "kwargs", "field"),
    [
        (CreateSuperAdminRequest, {"setup_token": "t", "email": "a@example.com", "name": "Owner"}, "password"),
        (AcceptInviteRequest, {"token": "t", "name": "Editor"}, "password"),
        (ResetPasswordRequest, {"token": "t"}, "password"),
        (ChangePasswordRequest, {"current_password": "oldpassword"}, "new_password"),
    ],
)
def test_password_setting_schemas_enforce_new_password_bounds(schema_cls, kwargs, field):
    """Every schema that sets a password must enforce NewPassword (8+ chars, <=72 UTF-8 bytes)."""
    with pytest.raises(ValidationError):
        schema_cls(**{**kwargs, field: "short"})
    with pytest.raises(ValidationError):
        schema_cls(**{**kwargs, field: "é" * 37})  # 74 UTF-8 bytes


def test_email_lookups_use_case_insensitive_helpers():
    """Routers must use get_user_by_email / get_email_owner rather than raw `User.email ==`."""
    violations = [
        str(path.relative_to(REPO_ROOT))
        for path in sorted((API_DIR / "routers").glob("*.py"))
        if re.search(r"\bUser\.email\s*==", path.read_text(encoding="utf-8"))
    ]
    assert not violations, (
        f"Direct case-sensitive `User.email ==` lookup in routers (use get_user_by_email / get_email_owner): {violations}"
    )


# ── 7. CLI stdlib-only, Dockerfile bundling, and SKILL.md parity ───────────────

def test_ffd_cli_is_stdlib_only():
    """apps/cli/ffd.py must stay Python stdlib-only so agents can run it anywhere."""
    ffd_path = CLI_DIR / "ffd.py"
    tree = ast.parse(ffd_path.read_text(encoding="utf-8"), filename=str(ffd_path))
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imports.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imports.add(node.module.split(".")[0])

    non_stdlib = sorted(imports - sys.stdlib_module_names)
    assert not non_stdlib, f"apps/cli/ffd.py imports non-stdlib modules: {non_stdlib}"


def test_dockerfiles_copy_apps_cli():
    """Both Dockerfiles must copy apps/cli so GET /cli/ffd and GET /cli/guide work."""
    for df in (REPO_ROOT / "Dockerfile.allinone", API_DIR / "Dockerfile"):
        assert re.search(r"COPY\s+apps/cli\b", df.read_text(encoding="utf-8")), (
            f"{df.relative_to(REPO_ROOT)} must COPY apps/cli"
        )


def test_shipped_review_skill_matches_ffd_cli():
    """The runtime skill served by /cli/guide must stay in sync with ffd.py commands and exit codes."""
    ffd = _load_module("ffd", CLI_DIR / "ffd.py")
    subparsers_action = next(a for a in ffd.build_parser()._actions if getattr(a, "choices", None))
    valid_cmds = set(subparsers_action.choices.keys())

    skill_text = (CLI_DIR / "skills" / "freeframed-review" / "SKILL.md").read_text(encoding="utf-8")
    unknown = sorted(set(re.findall(r"`ffd\s+([a-z0-9_-]+)\b", skill_text)) - valid_cmds)
    assert not unknown, f"SKILL.md references unknown ffd subcommands: {unknown} (valid: {sorted(valid_cmds)})"
    assert f"Exit codes: {ffd.EXIT_TIMEOUT}" in skill_text
    assert f"{ffd.EXIT_FAILED} means" in skill_text


# ── 8. Guest privacy & documentation link integrity ────────────────────────────

def test_guest_share_comments_never_serialize_private_emails(client, mock_db):
    """Guest-facing comment schemas and serialized /share/{token}/comments payloads
    must include comment authors/bodies while never leaking email addresses."""
    assert "email" not in AuthorInfo.model_fields
    assert "email" not in GuestAuthorInfo.model_fields

    asset_id, version_id, owner_id, guest_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    now = datetime.now(timezone.utc)
    owner = SimpleNamespace(
        id=owner_id, name="Creator", email="secret-owner@example.com",
        avatar_url=None, avatar_s3_key=None, is_agent=False,
    )
    guest = SimpleNamespace(id=guest_id, name="Client", email="secret-guest@example.com")

    def _comment(**overrides):
        base = dict(
            id=uuid.uuid4(), asset_id=asset_id, version_id=version_id, parent_id=None,
            author_id=None, guest_author_id=None, timecode_start=1.0, timecode_end=None,
            body="", resolved=False, visibility="public", is_cut=False, created_at=now, updated_at=now,
        )
        return SimpleNamespace(**{**base, **overrides})

    mock_db.join.return_value = mock_db
    mock_db.order_by.return_value = mock_db
    mock_db.all.return_value = [
        _comment(author_id=owner_id, body="Creator note"),
        _comment(guest_author_id=guest_id, timecode_start=2.0, body="Guest note"),
    ]
    tree_data = {
        "comments_by_parent": {}, "annotations": {}, "attachments": {}, "reactions": {},
        "users": {owner_id: owner}, "guests": {guest_id: guest},
    }
    link = SimpleNamespace(id=uuid.uuid4(), asset_id=asset_id, folder_id=None, show_versions=True)
    asset = SimpleNamespace(id=asset_id, name="Cut.mp4")

    with (
        patch("apps.api.routers.comments.validate_share_link_with_session", return_value=link),
        patch("apps.api.routers.comments._get_asset", return_value=asset),
        patch("apps.api.routers.comments.validate_asset_in_share", return_value=None),
        patch("apps.api.routers.comments._fetch_comment_tree_data", return_value=tree_data),
    ):
        resp = client.get("/share/tok-privacy/comments")

    assert resp.status_code == 200
    assert len(resp.json()) == 2
    assert "Creator note" in resp.text and "Client" in resp.text
    assert "secret-owner@example.com" not in resp.text
    assert "secret-guest@example.com" not in resp.text


def test_no_broken_local_markdown_and_compose_doc_links():
    """Relative file links across repo markdown files and docker-compose comments must resolve."""
    mod = _load_module("check_doc_links", REPO_ROOT / "scripts" / "check_doc_links.py")
    broken = mod.find_broken_doc_links(REPO_ROOT)
    assert not broken, f"Broken local doc links: {broken}"


# ── 9. pnpm-only lockfile guard ────────────────────────────────────────────────

def test_no_npm_or_yarn_lockfiles():
    """Use pnpm only; never commit package-lock.json or yarn.lock."""
    forbidden = [
        str(path.relative_to(REPO_ROOT))
        for path in _walk_files(REPO_ROOT)
        if path.name in {"package-lock.json", "yarn.lock"}
    ]
    assert not forbidden, f"Forbidden lockfiles present (use pnpm only): {forbidden}"
    assert (REPO_ROOT / "apps" / "web" / "pnpm-lock.yaml").is_file()
