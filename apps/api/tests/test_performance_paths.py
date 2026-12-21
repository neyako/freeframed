from datetime import datetime, timezone
from types import SimpleNamespace
import time
import uuid
from unittest.mock import MagicMock, patch

from starlette.requests import Request

from apps.api.config import settings
from apps.api.models.user import UserStatus
from apps.api.routers import events, hls_proxy
from apps.api.services import approval_service, s3_service


def _fake_request(headers: dict[str, str] | None = None) -> Request:
    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in (headers or {}).items()
    ]
    return Request({"type": "http", "headers": raw_headers})


def test_presigned_get_url_caches_identical_requests() -> None:
    s3_service._presign_get_cache.clear()
    fake_client = MagicMock()
    calls = 0

    def sign(op, Params, ExpiresIn):
        nonlocal calls
        calls += 1
        return f"http://nas.local/freeframe/{Params['Key']}?sig={calls}"

    fake_client.generate_presigned_url.side_effect = sign

    with (
        patch.object(settings, "s3_storage", "minio"),
        patch.object(settings, "s3_bucket", "freeframe"),
        patch.object(settings, "s3_public_endpoint", "http://nas.local"),
        patch.object(s3_service, "_get_presign_client", return_value=fake_client),
    ):
        first = s3_service.generate_presigned_get_url("processed/a/thumb.jpg")
        second = s3_service.generate_presigned_get_url("processed/a/thumb.jpg")
        other = s3_service.generate_presigned_get_url("processed/b/thumb.jpg")

    assert first == second
    assert first != other
    assert calls == 2


def test_presigned_get_url_adopts_the_url_another_worker_stored() -> None:
    s3_service._presign_get_cache.clear()
    expires_at = time.time() + 600
    fake_redis = MagicMock()
    fake_redis.set.return_value = f"{expires_at} http://nas.local/freeframe/a.jpg?sig=first-worker"

    with patch("apps.api.services.redis_service.get_redis", return_value=fake_redis):
        url = s3_service.generate_presigned_get_url("processed/a/thumb.jpg")

    assert url == "http://nas.local/freeframe/a.jpg?sig=first-worker"
    assert list(s3_service._presign_get_cache.values()) == [(expires_at, url)]
    s3_service._presign_get_cache.clear()


def test_hls_token_is_stable_within_the_hour_and_lasts_at_least_a_day() -> None:
    ids = {"asset_id": uuid.uuid4(), "version_id": uuid.uuid4()}
    opened = datetime(2026, 1, 1, 10, 5, tzinfo=timezone.utc)

    with patch.object(hls_proxy, "datetime") as clock:
        clock.now.return_value = opened
        first = hls_proxy.create_hls_token("processed/p/v1", **ids)
        clock.now.return_value = opened.replace(minute=59)
        reopened = hls_proxy.create_hls_token("processed/p/v1", **ids)
        clock.now.return_value = opened.replace(hour=11)
        next_hour = hls_proxy.create_hls_token("processed/p/v1", **ids)

    assert first == reopened != next_hour
    expiry = hls_proxy.jwt.get_unverified_claims(reopened)["exp"]
    assert expiry - opened.replace(minute=59).timestamp() >= 24 * 3600


def test_hls_segment_reuses_auth_cache_and_uses_x_accel_redirect() -> None:
    hls_proxy._hls_auth_cache.clear()
    token = hls_proxy.create_hls_token(
        "processed/p/v1",
        asset_id=uuid.uuid4(),
        version_id=uuid.uuid4(),
    )
    req = _fake_request({"x-use-accel": "1"})
    fake_db = MagicMock()

    with (
        patch.object(hls_proxy, "SessionLocal", return_value=fake_db),
        patch.object(hls_proxy, "_revalidate_hls_token", return_value="processed/p/v1") as reval,
        patch.object(hls_proxy, "is_local_minio", return_value=True),
        patch.object(
            hls_proxy,
            "generate_internal_presigned_get_path",
            return_value="/_internal_s3/freeframe/processed/p/v1/0/seg_000.ts?X-Amz-Signature=ok",
        ),
    ):
        resp1 = hls_proxy.hls_proxy("0/seg_000.ts", token=token, request=req)
        resp2 = hls_proxy.hls_proxy("0/seg_001.ts", token=token, request=req)

    assert reval.call_count == 1
    assert resp1.status_code == 200
    assert resp1.headers["X-Accel-Redirect"].startswith("/_internal_s3/")
    assert resp1.headers["Cache-Control"] == "private, max-age=3600"
    assert resp2.status_code == 200


def _fake_manifest_store() -> MagicMock:
    body = MagicMock()
    body.read.return_value = b"#EXTM3U"
    fake_s3 = MagicMock()
    fake_s3.get_object.return_value = {"Body": body}
    return fake_s3


def test_hls_variant_playlist_fetches_s3_once_via_lru_cache() -> None:
    hls_proxy._manifest_cache.clear()
    fake_s3 = _fake_manifest_store()

    with patch.object(hls_proxy, "get_s3_client", return_value=fake_s3):
        first = hls_proxy._fetch_manifest("processed/p/v1/0/playlist.m3u8")
        second = hls_proxy._fetch_manifest("processed/p/v1/0/playlist.m3u8")

    assert first == second == "#EXTM3U"
    assert fake_s3.get_object.call_count == 1


def test_hls_master_playlist_is_never_cached_because_renditions_are_added_later() -> None:
    hls_proxy._manifest_cache.clear()
    fake_s3 = _fake_manifest_store()

    with patch.object(hls_proxy, "get_s3_client", return_value=fake_s3):
        hls_proxy._fetch_manifest("processed/p/v1/master.m3u8")
        hls_proxy._fetch_manifest("processed/p/v1/master.m3u8")

    assert fake_s3.get_object.call_count == 2


def test_batch_presign_parts_authorizes_once(client, mock_db, auth_headers, test_user) -> None:
    version_id = uuid.uuid4()
    media = SimpleNamespace(
        version_id=version_id,
        s3_key_raw="raw/p/a/v/original.mp4",
        upload_id="up-1",
    )
    version = SimpleNamespace(id=version_id, created_by=test_user.id)
    mock_db.first.side_effect = [media, version]

    with patch(
        "apps.api.routers.upload.presign_upload_part",
        side_effect=lambda key, uid, num: f"https://s3.test/{key}?part={num}",
    ) as mock_presign:
        resp = client.post(
            "/upload/presign-parts",
            json={
                "s3_key": "raw/p/a/v/original.mp4",
                "upload_id": "up-1",
                "part_numbers": [1, 2, 3],
            },
            headers=auth_headers,
        )

    assert resp.status_code == 200
    data = resp.json()
    assert [p["part_number"] for p in data["parts"]] == [1, 2, 3]
    assert mock_presign.call_count == 3


def test_get_active_version_only_locks_when_requested() -> None:
    asset = SimpleNamespace(id=uuid.uuid4())
    version_id = uuid.uuid4()

    read_db = MagicMock()
    read_query = read_db.query.return_value.filter.return_value
    read_query.first.return_value = SimpleNamespace(id=version_id)
    approval_service.get_active_version(read_db, asset, version_id)
    read_query.with_for_update.assert_not_called()

    write_db = MagicMock()
    write_query = write_db.query.return_value.filter.return_value
    write_query.with_for_update.return_value.first.return_value = SimpleNamespace(id=version_id)
    approval_service.get_active_version(write_db, asset, version_id, for_update=True)
    write_query.with_for_update.assert_called_once()


def test_sse_authenticate_listener_accepts_agent_api_token() -> None:
    agent_id = uuid.uuid4()
    project_id = uuid.uuid4()
    fake_db = MagicMock()
    fake_agent = SimpleNamespace(id=agent_id, status=UserStatus.active, is_agent=True)

    with (
        patch.object(events, "SessionLocal", return_value=fake_db),
        patch("apps.api.middleware.auth.user_for_api_token", return_value=fake_agent) as lookup,
        patch.object(events, "require_project_role") as check_role,
    ):
        uid = events._authenticate_listener(project_id, "Bearer ffd_secret_token", None, None)

    assert uid == agent_id
    lookup.assert_called_once_with(fake_db, "ffd_secret_token")
    check_role.assert_called_once()
    fake_db.close.assert_called_once()

