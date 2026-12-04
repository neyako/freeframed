"""Unit tests for the optional stdlib SMTP email service."""
from __future__ import annotations

import smtplib
from unittest.mock import MagicMock

from apps.api.services import email_service


def _configure_smtp(monkeypatch, *, host: str = "smtp.example.com", use_tls: bool = True):
    monkeypatch.setattr(email_service.settings, "smtp_host", host)
    monkeypatch.setattr(email_service.settings, "smtp_port", 587 if use_tls else 465)
    monkeypatch.setattr(email_service.settings, "smtp_use_tls", use_tls)
    monkeypatch.setattr(email_service.settings, "smtp_user", "mailer")
    monkeypatch.setattr(email_service.settings, "smtp_password", "secret")
    monkeypatch.setattr(email_service.settings, "mail_from_address", "noreply@example.com")
    monkeypatch.setattr(email_service.settings, "mail_from_name", "freeframed")


def test_send_email_noop_when_smtp_host_unset(monkeypatch):
    _configure_smtp(monkeypatch, host="")
    submit = MagicMock()
    monkeypatch.setattr(email_service._email_executor, "submit", submit)

    email_service.send_email_async("a@example.com", "Hi", "<p>Hi</p>", "Hi")
    assert submit.call_count == 0
    assert email_service._send_smtp("a@example.com", "Hi", "<p>Hi</p>", "Hi") is False


def test_send_smtp_starttls_uses_context_manager(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    server = MagicMock()
    server.__enter__.return_value = server
    smtp_ctor = MagicMock(return_value=server)
    monkeypatch.setattr(email_service.smtplib, "SMTP", smtp_ctor)

    assert email_service._send_smtp("a@example.com", "Subj", "<p>Hello</p>", "Hello") is True
    smtp_ctor.assert_called_once_with("smtp.example.com", 587, timeout=15)
    server.starttls.assert_called_once_with()
    server.login.assert_called_once_with("mailer", "secret")
    server.sendmail.assert_called_once()
    server.__exit__.assert_called_once()


def test_send_smtp_ssl_path(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=False)
    server = MagicMock()
    server.__enter__.return_value = server
    ssl_ctor = MagicMock(return_value=server)
    monkeypatch.setattr(email_service.smtplib, "SMTP_SSL", ssl_ctor)

    assert email_service._send_smtp("a@example.com", "Subj", "<p>Hello</p>", "Hello") is True
    ssl_ctor.assert_called_once_with("smtp.example.com", 465, timeout=15)
    server.starttls.assert_not_called()
    server.sendmail.assert_called_once()
    server.__exit__.assert_called_once()


def test_send_smtp_retries_transient_connection_timeout_then_succeeds(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    sleeps: list[float] = []
    monkeypatch.setattr(email_service.time, "sleep", sleeps.append)

    server = MagicMock()
    server.__enter__.return_value = server
    attempts = 0

    def flaky_smtp(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise TimeoutError("timed out")
        return server

    monkeypatch.setattr(email_service.smtplib, "SMTP", flaky_smtp)

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is True
    assert attempts == 3
    assert sleeps == list(email_service._RETRY_DELAYS)
    server.sendmail.assert_called_once()


def test_send_smtp_retries_explicit_4xx_rejection(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    sleeps: list[float] = []
    monkeypatch.setattr(email_service.time, "sleep", sleeps.append)

    server = MagicMock()
    server.__enter__.return_value = server
    server.sendmail.side_effect = [
        smtplib.SMTPDataError(451, b"Try again later"),
        {},
    ]
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is True
    assert server.sendmail.call_count == 2
    assert sleeps == [email_service._RETRY_DELAYS[0]]


def test_send_smtp_does_not_retry_permanent_auth_or_ambiguous_sendmail_timeout(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    sleeps: list[float] = []
    monkeypatch.setattr(email_service.time, "sleep", sleeps.append)

    auth_server = MagicMock()
    auth_server.__enter__.return_value = auth_server
    auth_server.login.side_effect = smtplib.SMTPAuthenticationError(535, b"Bad credentials")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=auth_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is False
    assert auth_server.login.call_count == 1
    assert sleeps == []

    # Ambiguous socket timeout during sendmail must not risk duplicate delivery
    timeout_server = MagicMock()
    timeout_server.__enter__.return_value = timeout_server
    timeout_server.sendmail.side_effect = TimeoutError("read timeout during DATA")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=timeout_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is False
    assert timeout_server.sendmail.call_count == 1
    assert sleeps == []


def test_send_smtp_quit_error_does_not_override_sendmail_result(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    sleeps: list[float] = []
    monkeypatch.setattr(email_service.time, "sleep", sleeps.append)

    # Ambiguous DATA timeout followed by a 421 QUIT error must NOT trigger retries
    failing_quit_server = MagicMock()
    failing_quit_server.__enter__.return_value = failing_quit_server
    failing_quit_server.sendmail.side_effect = TimeoutError("read timeout during DATA")
    failing_quit_server.__exit__.side_effect = smtplib.SMTPResponseException(421, b"Closing")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=failing_quit_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is False
    assert failing_quit_server.sendmail.call_count == 1
    assert sleeps == []

    # Permanent 5xx rejection followed by a 421 QUIT error must NOT trigger retries
    perm_server = MagicMock()
    perm_server.__enter__.return_value = perm_server
    perm_server.sendmail.side_effect = smtplib.SMTPDataError(550, b"Mailbox unavailable")
    perm_server.__exit__.side_effect = smtplib.SMTPResponseException(421, b"Closing")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=perm_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is False
    assert perm_server.sendmail.call_count == 1
    assert sleeps == []

    # Successful sendmail followed by a failing QUIT still succeeds with no retry
    ok_server = MagicMock()
    ok_server.__enter__.return_value = ok_server
    ok_server.__exit__.side_effect = smtplib.SMTPResponseException(421, b"Closing")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=ok_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is True
    assert ok_server.sendmail.call_count == 1
    assert sleeps == []

    # Permanent 535 login failure followed by a 421 QUIT error must NOT trigger retries
    auth_quit_server = MagicMock()
    auth_quit_server.__enter__.return_value = auth_quit_server
    auth_quit_server.login.side_effect = smtplib.SMTPAuthenticationError(535, b"Bad credentials")
    auth_quit_server.__exit__.side_effect = smtplib.SMTPResponseException(421, b"Closing")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=auth_quit_server))

    assert email_service._send_smtp("a@example.com", "Reset", "<p>Link</p>", "Link") is False
    assert auth_quit_server.login.call_count == 1
    assert auth_quit_server.sendmail.call_count == 0
    assert sleeps == []


def test_send_smtp_closes_socket_when_starttls_fails(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    monkeypatch.setattr(email_service.time, "sleep", lambda _: None)

    server = MagicMock()
    server.__enter__.return_value = server
    server.starttls.side_effect = OSError("TLS handshake failed")
    monkeypatch.setattr(email_service.smtplib, "SMTP", MagicMock(return_value=server))

    assert email_service._send_smtp("a@example.com", "Subj", "<p>Hi</p>", "Hi") is False
    # Context manager __exit__ ran for every attempt so sockets never leak
    assert server.__exit__.call_count == 1 + len(email_service._RETRY_DELAYS)


def test_send_email_async_swallows_executor_runtime_error(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    monkeypatch.setattr(
        email_service._email_executor,
        "submit",
        MagicMock(side_effect=RuntimeError("cannot schedule new futures after shutdown")),
    )

    email_service.send_password_reset_email("a@example.com", "https://example.com/reset?t=1")


def test_html_helpers_escape_user_input(monkeypatch):
    _configure_smtp(monkeypatch, use_tls=True)
    captured: list[tuple] = []
    monkeypatch.setattr(email_service, "send_email_async", lambda *args: captured.append(args))

    email_service.send_mention_email(
        "a@example.com",
        "<script>alert(1)</script>",
        'Cut "1" & 2',
        "Check <b>this</b>",
        "https://example.com/a?x=1&y='2'",
        workspace_name="<Studio>",
    )

    assert len(captured) == 1
    _, _, html_body, _ = captured[0]
    assert "<script>" not in html_body
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in html_body
    assert "&lt;Studio&gt;" in html_body
    assert "&#x27;2&#x27;" in html_body
