# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project follows [Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Compatibility CI for the Node.js version used by the production image.
- Background upstream health checks (`healthCheck.intervalMs`,
  `healthCheck.maxAgeMs`) on a fixed schedule with one shared `plimit`
  concurrency limit; client requests no longer trigger probes.
- `healthy_nodes` and `last_health_check` fields on `/health`.
- Tutorial site in `docs/`, published to GitHub Pages by CI. `docs/site.json`
  turns AdSense on or off.

### Changed

- Publish the dynamic JavaScript badge from a dedicated `badges` branch.
- Honor `logging: false` across routine startup, health-check, routing, retry,
  and request-body logs.
- Limit coverage workflow artifacts to the JSON data required for pull request
  comments.
- `/health` returns HTTP 503 with `status: "UNAVAILABLE"` while no upstream is
  routable, including startup. Use `/version` for process liveness.
- Forwarding retries prefer healthy nodes not yet tried for the request.
  Network errors and timeouts reuse a tried node only when no other remains.
- Each failed forwarding attempt, including HTTP 5xx, counts toward the
  circuit breaker and the per-node access and error counters.
- `timeout` covers the full response body, not only the response headers.
- Upstream HTTPS connections are reused with Node's global-agent defaults.
- The shipped `config.yaml` validates upstream TLS certificates
  (`rejectUnauthorized: true`).

### Fixed

- Include the configured health-check probe in production Docker images.
- Preserve upstream GET status codes in response metadata and count upstream
  5xx responses as circuit-breaker failures.
- Health checks send the configured per-node `headers` such as `X-Edge-Key`.
- Concurrent cache misses no longer probe every upstream per request, which
  amplified slow upstreams into clustered timeouts and "Failed to choose node".
- Reject nodes whose `jussi_num` is not an integer instead of corrupting the
  latest-block tracking used to drop lagging nodes.
- The Docker health check no longer reports containers that serve HTTPS as
  unhealthy. It connects to `127.0.0.1`, which a public certificate does not
  name, so it now verifies only the certificate chain.
- When an upstream times out, the `error` field contains the message instead of
  `{}`.
- `run.sh` passes `DEBUG` to the container.

## 1.1.0 - 2026-07-21

### Added

- Pluggable, weighted, sticky, and latency-aware routing strategies.
- Per-node circuit breaker with cooldown and fail-open behavior.
- Health, version, and Prometheus metrics endpoints.
- Jest coverage thresholds and pull request coverage reports.
- Reproducible CI, dependency updates, Docker health checks, and repository
  policies.

### Changed

- Require Node.js 22 or newer.
- Make `npm run check` validate linting, formatting, test coverage, and syntax.
- Use Express's built-in JSON parser and production-only Docker dependencies.

### Fixed

- Make the CSV statistics utility compatible with the project's ESM runtime.
- Always attempt forwarding once when retry count is zero or omitted.
