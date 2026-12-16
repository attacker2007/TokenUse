# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in TokenUse, please report it privately rather than opening a public issue:

- Use GitHub **Private Vulnerability Reporting** (Security tab -> *Report a vulnerability*), or contact the repository maintainers directly.
- Include steps to reproduce, affected version, and potential impact.

## Built-in Security Controls

TokenUse is designed for safe local and optional self-hosted operation:

- **Loopback by Default:** `tokenuse serve` / `tokenuse ui` binds to `127.0.0.1` by default and validates the `Host` header to mitigate DNS rebinding attacks.
- **Remote Config Trust Boundary:** When bound to a non-loopback host (e.g. `0.0.0.0`) without `--allow-remote-config` (`TOKENUSE_ALLOW_REMOTE_CONFIG=1`), local `file`/`directory` sources, `${ENV_VAR}` placeholders, and private/link-local/metadata SSRF targets are blocked (`403 ERR_REMOTE_SOURCE_FORBIDDEN`).
- **API Authentication & CSRF Protection:** Pass `--api-token <token>` (`TOKENUSE_API_TOKEN`) to require Bearer authentication on mutating routes (`POST /api/usage/ingest`, `POST /api/refresh`, `PUT /api/sources`, `PUT /api/pricing`). Mutating API endpoints also enforce same-origin `Origin` checks and `application/json` `Content-Type`.
- **Credential Redaction:** API tokens, sensitive headers, sensitive query parameters, and sensitive request body fields are masked (`***REDACTED***`) in CLI listings and `GET`/`PUT /api/sources` responses while preserving `${ENV_VAR}` references.
- **HTTP Hardening:** Serves strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, symlink-safe static asset resolution, 5 MiB request body caps, and CSV formula neutralization.
