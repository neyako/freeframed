"""Optional SMTP email delivery.

When SMTP_HOST is unset (the usual homelab setup), every send is a silent no-op
so the API never queues failing jobs or logs tracebacks. When SMTP_HOST is set,
messages are sent asynchronously on a small background thread pool so request
handlers never wait on SMTP handshakes.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from html import escape
import logging
import smtplib
import time
from typing import Optional

from ..config import settings

logger = logging.getLogger(__name__)

_email_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="smtp-send")
_RETRY_DELAYS = (2.0, 5.0)
_PRE_SEND_TRANSIENT_SMTP_ERRORS = (
    smtplib.SMTPConnectError,
    smtplib.SMTPServerDisconnected,
    smtplib.SMTPHeloError,
)


def _is_4xx_rejection(exc: Exception) -> bool:
    if isinstance(exc, smtplib.SMTPResponseException):
        return 400 <= exc.smtp_code < 500
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return bool(exc.recipients) and all(
            400 <= code < 500 for code, _ in exc.recipients.values()
        )
    return False


def _is_pre_send_transient(exc: Exception) -> bool:
    # smtplib.SMTPException subclasses OSError, so classify SMTP errors before OSError.
    if isinstance(exc, _PRE_SEND_TRANSIENT_SMTP_ERRORS):
        return True
    if isinstance(exc, smtplib.SMTPException):
        return _is_4xx_rejection(exc)
    return isinstance(exc, OSError)


def _wrap_html(subject: str, body_html: str, workspace_name: str = "freeframed") -> str:
    ws = escape(workspace_name or "freeframed")
    year = datetime.now(timezone.utc).year
    return (
        "<!DOCTYPE html><html><head><meta charset='utf-8'>"
        f"<title>{escape(subject)}</title></head>"
        "<body style=\"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;"
        "line-height:1.6;color:#333;background:#f5f5f5;margin:0;padding:32px 16px;\">"
        "<div style='max-width:560px;margin:0 auto;background:#fff;border-radius:8px;padding:28px;'>"
        f"<h1 style='color:#4F46E5;font-size:20px;margin:0 0 20px 0;'>{ws}</h1>"
        f"{body_html}"
        "</div>"
        f"<p style='text-align:center;color:#888;font-size:12px;margin-top:20px;'>&copy; {year} {ws}</p>"
        "</body></html>"
    )


def _button(href: str, label: str) -> str:
    return (
        f"<p><a href='{escape(href, quote=True)}' style='display:inline-block;padding:10px 20px;"
        "background:#4F46E5;color:#fff;text-decoration:none;border-radius:6px;font-weight:500;'>"
        f"{escape(label)}</a></p>"
    )


def _send_smtp_once(to_email: str, raw_message: str) -> tuple[bool, bool, Exception | None]:
    """Attempt one SMTP delivery.

    Returns (sent, retryable, error). Only failures known to happen before the
    server accepted the message (connection/TLS/login transient errors, or an
    explicit 4xx rejection during sendmail) are marked retryable. Once an
    in-session step records an outcome (TLS, login, or sendmail), any cleanup /
    QUIT error on context exit cannot replace or reclassify that outcome.
    """
    smtp_cls = smtplib.SMTP if settings.smtp_use_tls else smtplib.SMTP_SSL
    outcome: tuple[bool, bool, Exception | None] | None = None
    try:
        with smtp_cls(settings.smtp_host, settings.smtp_port, timeout=15) as server:
            try:
                if settings.smtp_use_tls:
                    server.starttls()
                if settings.smtp_user and settings.smtp_password:
                    server.login(settings.smtp_user, settings.smtp_password)
            except Exception as exc:
                outcome = (False, _is_pre_send_transient(exc), exc)
            else:
                try:
                    server.sendmail(settings.mail_from_address, [to_email], raw_message)
                    outcome = (True, False, None)
                except Exception as exc:
                    outcome = (False, _is_4xx_rejection(exc), exc)
    except Exception as exc:
        if outcome is not None:
            logger.debug("Ignoring SMTP cleanup error for %s: %s", to_email, exc)
            return outcome
        return False, _is_pre_send_transient(exc), exc

    if outcome is None:
        return False, False, None
    return outcome


def _send_smtp(to_email: str, subject: str, html_body: str, text_body: str) -> bool:
    if not settings.smtp_host:
        return False

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = f"{settings.mail_from_name} <{settings.mail_from_address}>"
    msg["To"] = to_email
    msg.attach(MIMEText(text_body, "plain"))
    msg.attach(MIMEText(html_body, "html"))
    raw_message = msg.as_string()

    delays = (0.0, *_RETRY_DELAYS)
    last_exc: Exception | None = None
    for attempt, delay in enumerate(delays, start=1):
        if delay:
            time.sleep(delay)
        sent, retryable, exc = _send_smtp_once(to_email, raw_message)
        if sent:
            return True
        last_exc = exc
        if not retryable:
            break
        if attempt < len(delays):
            logger.info(
                "Transient SMTP error sending to %s (attempt %d/%d): %s",
                to_email,
                attempt,
                len(delays),
                exc,
            )

    logger.warning("SMTP send to %s failed: %s", to_email, last_exc)
    return False


def send_email_async(to_email: str, subject: str, html_body: str, text_body: str) -> None:
    """Queue an SMTP send on the background pool, or no-op if SMTP is unconfigured."""
    if not settings.smtp_host:
        return
    try:
        _email_executor.submit(_send_smtp, to_email, subject, html_body, text_body)
    except RuntimeError as exc:
        logger.warning("Failed to queue SMTP email to %s: %s", to_email, exc)


def send_invite_email(
    to_email: str,
    inviter_name: str,
    org_name: str,
    invite_link: str,
    expiry_days: int = 7,
    workspace_name: str = "freeframed",
) -> None:
    subject = f"You've been invited to join {org_name}"
    body_html = (
        "<h2>You're invited!</h2>"
        f"<p><strong>{escape(inviter_name)}</strong> invited you to join <strong>{escape(org_name)}</strong>.</p>"
        f"{_button(invite_link, 'Accept Invitation')}"
        f"<p style='color:#888;font-size:13px;'>This invitation expires in {expiry_days} days.</p>"
    )
    text_body = f"{inviter_name} invited you to join {org_name}. Accept here: {invite_link}"
    send_email_async(to_email, subject, _wrap_html(subject, body_html, workspace_name), text_body)


def send_password_reset_email(
    to_email: str,
    reset_link: str,
    expiry_minutes: int = 60,
    workspace_name: str = "freeframed",
) -> None:
    subject = f"Reset your {workspace_name} password"
    body_html = (
        "<h2>Reset your password</h2>"
        "<p>We received a request to reset your password.</p>"
        f"{_button(reset_link, 'Reset Password')}"
        f"<p style='color:#888;font-size:13px;'>This link expires in {expiry_minutes} minutes.</p>"
    )
    text_body = (
        f"Reset your password: {reset_link}\n\n"
        f"This link expires in {expiry_minutes} minutes."
    )
    send_email_async(to_email, subject, _wrap_html(subject, body_html, workspace_name), text_body)


def send_mention_email(
    to_email: str,
    mentioner_name: str,
    asset_name: str,
    comment_preview: str,
    asset_link: str,
    workspace_name: str = "freeframed",
) -> None:
    subject = f"{mentioner_name} mentioned you on {asset_name}"
    body_html = (
        f"<p><strong>{escape(mentioner_name)}</strong> mentioned you on <strong>{escape(asset_name)}</strong>:</p>"
        f"<blockquote style='border-left:3px solid #4F46E5;padding-left:12px;color:#555;'>"
        f"{escape(comment_preview)}</blockquote>"
        f"{_button(asset_link, 'View Comment')}"
    )
    text_body = f"{mentioner_name} mentioned you on {asset_name}: {comment_preview}\n\nView: {asset_link}"
    send_email_async(to_email, subject, _wrap_html(subject, body_html, workspace_name), text_body)


def send_approval_email(
    to_email: str,
    reviewer_name: str,
    asset_name: str,
    status: str,
    asset_link: str,
    note: Optional[str] = None,
    workspace_name: str = "freeframed",
) -> None:
    subject = f"{asset_name} has been {status}"
    note_html = (
        f"<blockquote style='border-left:3px solid #4F46E5;padding-left:12px;color:#555;'>{escape(note)}</blockquote>"
        if note
        else ""
    )
    body_html = (
        f"<p><strong>{escape(reviewer_name)}</strong> {escape(status)} <strong>{escape(asset_name)}</strong>.</p>"
        f"{note_html}"
        f"{_button(asset_link, 'View Asset')}"
    )
    text_body = f"{reviewer_name} {status} {asset_name}.{' Note: ' + note if note else ''}\n\nView: {asset_link}"
    send_email_async(to_email, subject, _wrap_html(subject, body_html, workspace_name), text_body)


def send_project_added_email(
    to_email: str,
    adder_name: str,
    project_name: str,
    project_link: str,
    role: Optional[str] = None,
    workspace_name: str = "freeframed",
) -> None:
    subject = f"You've been added to {project_name}"
    role_text = f" as <strong>{escape(role)}</strong>" if role else ""
    body_html = (
        f"<p><strong>{escape(adder_name)}</strong> added you to <strong>{escape(project_name)}</strong>{role_text}.</p>"
        f"{_button(project_link, 'Open Project')}"
    )
    text_body = f"{adder_name} added you to {project_name}.\n\nView: {project_link}"
    send_email_async(to_email, subject, _wrap_html(subject, body_html, workspace_name), text_body)
