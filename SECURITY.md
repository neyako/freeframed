# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| latest  | Yes       |

## Reporting a Vulnerability

**Please do NOT open a public issue for security vulnerabilities.**

Instead, report vulnerabilities via [GitHub Security Advisories](https://github.com/neyako/freeframed/security/advisories/new). If the issue also affects upstream [FreeFrame](https://github.com/Techiebutler/freeframe), please report it there too ([upstream advisories](https://github.com/Techiebutler/freeframe/security/advisories/new)).

Include:
- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

We will acknowledge your report within **48 hours** and provide a timeline for the fix.

## Security Practices

- All authentication uses httpOnly JWT cookies with short-lived access tokens (15 min) and rotating refresh tokens (7 days), plus SHA-256 hashed API tokens for agent accounts
- Passwords are hashed with bcrypt
- Per-endpoint rate limiting on sensitive routes (auth, share, setup, embeds)
- Share links support password protection with Redis-backed sessions
- Upload endpoints verify ownership before presigning
- SSE events require project membership
- HLS streaming uses token-authenticated proxy with directory traversal prevention
- Entities use soft delete by default, with scheduled retention purge for expired trash
