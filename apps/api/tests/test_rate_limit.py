"""Tests for rate limiting functionality."""
import pytest
from unittest.mock import MagicMock, patch


class TestCheckRateLimit:
    """Tests for the Redis-based rate limit checker."""

    @patch("apps.api.services.redis_service.get_redis")
    def test_allows_request_under_limit(self, mock_get_redis):
        mock_redis = MagicMock()
        mock_redis.get.return_value = None
        mock_pipe = MagicMock()
        mock_redis.pipeline.return_value = mock_pipe
        mock_get_redis.return_value = mock_redis

        from apps.api.services.redis_service import check_rate_limit

        allowed, retry_after = check_rate_limit("127.0.0.1", "test_action", 5, 60)

        assert allowed is True
        assert retry_after == 0
        mock_pipe.incr.assert_called_once()
        mock_pipe.expire.assert_called_once()
        mock_pipe.execute.assert_called_once()

    @patch("apps.api.services.redis_service.get_redis")
    def test_blocks_request_at_limit(self, mock_get_redis):
        mock_redis = MagicMock()
        mock_redis.get.return_value = "5"
        mock_redis.ttl.return_value = 42
        mock_get_redis.return_value = mock_redis

        from apps.api.services.redis_service import check_rate_limit

        allowed, retry_after = check_rate_limit("127.0.0.1", "test_action", 5, 60)

        assert allowed is False
        assert retry_after == 42

    @patch("apps.api.services.redis_service.get_redis")
    def test_allows_request_below_limit(self, mock_get_redis):
        mock_redis = MagicMock()
        mock_redis.get.return_value = "3"
        mock_pipe = MagicMock()
        mock_redis.pipeline.return_value = mock_pipe
        mock_get_redis.return_value = mock_redis

        from apps.api.services.redis_service import check_rate_limit

        allowed, retry_after = check_rate_limit("127.0.0.1", "test_action", 5, 60)

        assert allowed is True
        assert retry_after == 0

    @patch("apps.api.services.redis_service.get_redis")
    def test_retry_after_minimum_is_one(self, mock_get_redis):
        mock_redis = MagicMock()
        mock_redis.get.return_value = "10"
        mock_redis.ttl.return_value = -1
        mock_get_redis.return_value = mock_redis

        from apps.api.services.redis_service import check_rate_limit

        allowed, retry_after = check_rate_limit("127.0.0.1", "test_action", 10, 60)

        assert allowed is False
        assert retry_after == 1


class TestRateLimitDependency:
    """Tests for the FastAPI rate_limit dependency."""

    @patch("apps.api.middleware.rate_limit.check_rate_limit")
    def test_allows_when_under_limit(self, mock_check):
        mock_check.return_value = (True, 0)
        mock_request = MagicMock()
        mock_request.headers.get.return_value = "10.0.0.1"

        from apps.api.middleware.rate_limit import rate_limit

        dep = rate_limit("test", 5, 60)
        dep(mock_request)  # Should not raise

        mock_check.assert_called_once_with("10.0.0.1", "test", 5, 60)

    @patch("apps.api.middleware.rate_limit.check_rate_limit")
    def test_raises_429_when_over_limit(self, mock_check):
        mock_check.return_value = (False, 30)
        mock_request = MagicMock()
        mock_request.headers.get.return_value = "10.0.0.1"

        from apps.api.middleware.rate_limit import rate_limit

        dep = rate_limit("test", 5, 60)
        with pytest.raises(Exception) as exc_info:
            dep(mock_request)
        assert exc_info.value.status_code == 429

    @patch("apps.api.middleware.rate_limit.check_rate_limit")
    def test_falls_back_to_client_host(self, mock_check):
        mock_check.return_value = (True, 0)
        mock_request = MagicMock()
        mock_request.headers.get.return_value = None
        mock_request.client.host = "192.168.1.1"

        from apps.api.middleware.rate_limit import rate_limit

        dep = rate_limit("test", 5, 60)
        dep(mock_request)

        mock_check.assert_called_once_with("192.168.1.1", "test", 5, 60)


class TestCorsOnShortCircuitedResponses:
    """Per-route 429s still pass through CORS headers so cross-origin browsers
    can read the status and Retry-After header."""

    ORIGIN = "http://localhost:3000"

    def test_rate_limited_response_carries_cors_headers(self, client):
        with patch("apps.api.middleware.rate_limit.check_rate_limit", return_value=(False, 7)):
            resp = client.post(
                "/auth/login",
                json={"email": "a@example.com", "password": "secret"},
                headers={"Origin": self.ORIGIN},
            )

        assert resp.status_code == 429
        assert resp.headers["access-control-allow-origin"] == self.ORIGIN
        assert "retry-after" in resp.headers["access-control-expose-headers"].lower()

    def test_preflight_is_answered_without_counting_against_the_limit(self, client):
        with patch("apps.api.middleware.rate_limit.check_rate_limit", return_value=(False, 7)) as check:
            resp = client.options(
                "/auth/login",
                headers={"Origin": self.ORIGIN, "Access-Control-Request-Method": "POST"},
            )

        assert resp.status_code == 200
        check.assert_not_called()

    @pytest.mark.parametrize(
        ("method", "path", "json_body"),
        [
            ("GET", "/share/tok/assets", None),
            ("GET", "/share/tok/versions/00000000-0000-0000-0000-000000000001", None),
            ("GET", "/share/tok/stream/00000000-0000-0000-0000-000000000001", None),
            ("GET", "/share/tok/comments", None),
            ("POST", "/share/tok/comment", {"body": "hi"}),
            ("DELETE", "/share/tok/comments/00000000-0000-0000-0000-000000000001", None),
        ],
    )
    def test_public_share_routes_enforce_route_rate_limits(
        self, client, method, path, json_body
    ):
        with patch("apps.api.middleware.rate_limit.check_rate_limit", return_value=(False, 12)):
            resp = client.request(method, path, json=json_body)

        assert resp.status_code == 429
        assert resp.headers["retry-after"] == "12"
