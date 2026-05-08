# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] — 2026-05-07

### Added
- Initial release.
- `createBitbucketCloudClient(options)` factory with 9 methods covering pull
  requests, tags, workspaces, repositories, and the current user. Each
  paginated resource has both a single-page form (returns `{ values, next }`)
  and an auto-paginate form.
- Auto-pagination follows Bitbucket's `next` URL chain.
- **`nextUrl` host validation**: every URL the toolkit follows — whether
  passed in via `nextUrl` or returned mid-pagination — must match the
  configured `baseUrl` host. Mismatches throw `BitbucketConfigError` before
  any HTTP request is sent. Prevents bearer-token leaks via tampered links.
- Rate-limit aware with three configuration forms: `false` (disabled),
  `true` (default — 2 retries, max 30s wait), or
  `{ maxRetries, maxDelayMs }`. Respects `Retry-After` (seconds or HTTP-date).
- Six error classes: `BitbucketError`, `BitbucketConfigError`,
  `BitbucketAuthError`, `BitbucketNotFoundError`, `BitbucketRateLimitError`,
  `BitbucketApiError`.
- Zero dependencies, ESM, Node ≥ 18.

### Notes — behavior change vs. raw fetch
Most Bitbucket clients fail-fast on HTTP 429. With `autoRetryRateLimit: true`
(the default), this toolkit transparently retries 429 responses up to twice,
respecting `Retry-After`. Callers migrating from manual `fetch` calls will
see different behavior on rate-limited workloads. The toolkit does **not**
retry 401/403 — token-expiry errors still surface immediately as
`BitbucketAuthError`. Set `autoRetryRateLimit: false` to preserve fail-fast
behavior.

[0.1.0]: https://github.com/hameddk/bitbucket-cloud-client/releases/tag/v0.1.0
