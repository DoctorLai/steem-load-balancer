# Steem Load Balancer
[![CI](https://github.com/DoctorLai/steem-load-balancer/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/DoctorLai/steem-load-balancer/actions/workflows/ci.yaml)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-43853d?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)
[![Code style: Prettier](https://img.shields.io/badge/code_style-prettier-ff69b4.svg?logo=prettier&logoColor=white)](https://prettier.io)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Privacy: no telemetry](https://img.shields.io/badge/privacy-no_telemetry-2ea44f.svg)](PRIVACY.md)

[![Docker pulls](https://img.shields.io/docker/pulls/justyy/steem-load-balancer)](https://hub.docker.com/r/justyy/steem-load-balancer)
[![Docker image size](https://img.shields.io/docker/image-size/justyy/steem-load-balancer/latest)](https://hub.docker.com/r/justyy/steem-load-balancer)
[![Docker stars](https://img.shields.io/docker/stars/justyy/steem-load-balancer)](https://hub.docker.com/r/justyy/steem-load-balancer)

<details>
<summary>Repository activity and languages</summary>

[![JavaScript](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FDoctorLai%2Fsteem-load-balancer%2Fbadges%2F.github%2Fbadges%2Fjavascript.json)](https://github.com/DoctorLai/steem-load-balancer)
[![Top language](https://img.shields.io/github/languages/top/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer)
[![Repo size](https://img.shields.io/github/repo-size/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer)
[![Last commit](https://img.shields.io/github/last-commit/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer/commits/main)
[![Commit activity](https://img.shields.io/github/commit-activity/m/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer/commits/main)
[![Stars](https://img.shields.io/github/stars/DoctorLai/steem-load-balancer?logo=github)](https://github.com/DoctorLai/steem-load-balancer)
[![Watchers](https://img.shields.io/github/watchers/DoctorLai/steem-load-balancer?logo=github)](https://github.com/DoctorLai/steem-load-balancer)
[![Forks](https://img.shields.io/github/forks/DoctorLai/steem-load-balancer?logo=github)](https://github.com/DoctorLai/steem-load-balancer/forks)
[![Open issues](https://img.shields.io/github/issues/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer/issues)
[![Open PRs](https://img.shields.io/github/issues-pr/DoctorLai/steem-load-balancer)](https://github.com/DoctorLai/steem-load-balancer/pulls)

</details>

Follow the [tutorial](https://doctorlai.github.io/steem-load-balancer/) to set it up step by step.
Here is the [AI-generated documentation](https://deepwiki.com/DoctorLai/steem-load-balancer/) by Deep-Wiki.

## Overview
The Steem Load Balancer is a Node.js-based application designed to distribute API requests across a list of predefined Steem Blockchain RPC Nodes. It enhances application availability and reliability by routing requests to the most responsive node. 

This project was developed by STEEM's Top Witness, [@justyy](https://steemyy.com), who also established Two STEEM Load Balancer RPC Nodes, [steem.justyy.com](https://steem.justyy.com) (New York) and [api.steemyy.com](https://api.steemyy.com) (London), using this project as its foundation.

A similar service, [https://steem.senior.workers.dev](https://steem.senior.workers.dev/), is based on CloudFlare Worker which runs at the CloudFlare Edge Network but comes with a daily quota of 100,000 requests.

Another similar service, [https://api2.steemyy.com](https://api2.steemyy.com) is based on CloudFlare's snippets. This node requires a CloudFlare Paid Plan (Pro+) and it will route to a quickest RPC node. See [steem-proxy-cloudflare](https://github.com/DoctorLai/steem-proxy-cloudflare) for more information.

![image](https://github.com/user-attachments/assets/02f6265d-1ad0-40b4-a5e7-a400dab689eb)

## Motivation
The primary motivation behind this project is to provide a scalable and reliable Load Balancer Node that can be integrated into applications to improve their availability and performance. Unlike CloudFlare-based solutions, this setup does not have a daily request quota, making it suitable for high-demand applications.

Other blockchains such as Hive and Blurt need changes to the health check, because their public nodes do not report the required `jussi_num` (see [A Healthy Node](#a-healthy-node)).

## Features
- Load Balancing: Distributes requests across multiple Steem API servers. The `jussi_num` and `status` are checked before a node is chosen (See below).
- Pluggable Routing Strategies: Choose how the upstream node is selected - `max_jussi_number`, `latest_version`, `lowest_latency`, `weighted`, `random` or `first` (see [Configuration](#configuration)).
- Weighted & Sticky Routing: Bias traffic towards higher-capacity nodes with per-node `weights`, or pin all clients to a single upstream node with `sticky` routing.
- Background Health Checks: Probe upstreams on startup and periodically with one shared concurrency limit. Client requests never trigger probes.
- Circuit Breaker: Ejects a node after repeated health-check or forwarding failures and re-admits it after a cooldown. It fails open when every healthy node would be ejected, so breakers alone never stall routing.
- Health, Version & Metrics Endpoints: Lightweight `/health` and `/version` endpoints plus a Prometheus `/metrics` scrape endpoint (see [API Endpoints](#api-endpoints)).
- Rate Limiting: Protects against abuse by limiting the number of requests. For example, maximum 600 requests per 10 second window. This can be set in the [config.yaml](./config.yaml).
- Configurable Logging: Provides detailed operational logs when enabled and can be disabled for privacy-sensitive deployments.
- SSL Support: Configurable SSL certificates for secure HTTPS communication. Reject or Ignore the SSL certificates when forwarding the requests via the field `rejectUnauthorized` in [config.yaml](./config.yaml)

## How It Works?
One background monitor checks the configured nodes on startup. Each check sends a `get_version` POST and a Jussi status GET, including the node's configured custom headers. The monitor waits for the cycle to finish, publishes its healthy results in response-completion order, then waits `healthCheck.intervalMs` (default: 5000) before starting again. Cycles never overlap, and `plimit` bounds concurrent node checks across the application. Each node check can have two HTTP requests in flight.

Requests select from this in-memory snapshot; cache misses never start probes. Requests that arrive before the first cycle finishes wait for it once, then routing never waits on probes. The configured strategy selects among the first `firstK` responders of the latest cycle, in response order. A cached choice is reused only while its TTL and current health remain valid. A failed forward counts toward that node's circuit breaker; it does not remove the node from the snapshot, so one slow or failing request cannot take every node out of rotation. When no fresh healthy node remains, `/` and `/health` return HTTP 503.

The shared HTTPS agent matches Node's global agent defaults: keep-alive connection reuse, LIFO socket scheduling, a 5-second idle-socket timeout and no socket cap. Certificate validation is enabled in the shipped configuration.

## Architecture
<img width="799" height="675" alt="image" src="https://github.com/user-attachments/assets/3d358f3b-1a9a-456a-af85-e19d68ec9259" />
<img width="748" height="595" alt="image" src="https://github.com/user-attachments/assets/827ffc7a-1513-4bee-8fc6-0530154a5db9" />


### Better Algorithms?
The Steem blockchain ensures idempotency at the transaction level when the signed content is identical. See [Testing Parallel Transfer on STEEM](https://steemit.com/steem/@justyy/testing-parallel-transfer-on-steem) which means that: 

> We can simplify the load-balancing logics. Just fan out the requests to multiple nodes and return the quickest response.

However, this is against the idea of load balancing. Fanning out requests will be putting loads on RPC nodes.

### A Healthy Node
A Steem RPC node should return the following to indicate the healthy state. The `jussi_num` needs to catch up with the latest block height. If the `jussi_num` is far behind, e.g. the `max_jussi_number_diff` in [config.yaml](./config.yaml), then the node will not be considered. Currently, it is set to 500 (roughly 25 minutes of blocks).

```json
{
  "status": "OK",
  "datetime": "2025-02-01T11:06:30.781448",
  "source_commit": "ae6c6c77601436e496a8816ece2cbc6e26fbe3c2",
  "docker_tag": "latest",
  "jussi_num": 92629431
}
```

## Configuration
The configuration for the Steem Load Balancer is specified in the [config.yaml](./config.yaml) file. Here's a breakdown of the configuration options:

Configuration File: [config.yaml](./config.yaml)
```yaml
nodes:
  - "https://api2.justyy.com"
  - "https://api.justyy.com"
  - "https://api.steemit.com"
  # - "https://api.steemitdev.com"
  # - "https://api.pennsif.net"
  # - "https://api.moecki.online"
  # - "https://api.botsteem.com"
  # - "https://api.steememory.com"
rateLimit:
  windowMs: 10000
  maxRequests: 600
headers:
  "https://api.justyy.com":
    "X-Edge-Key": "${X_EDGE_KEY}"
  "https://api2.justyy.com":
    "X-Edge-Key": "${X_EDGE_KEY}"
version: "${STEEM_LB_VERSION}"
max_age: 3
logging: true
max_payload_size: "5mb"
max_jussi_number_diff: 500
min_blockchain_version: "0.23.0"
logging_max_body_len: 100
retry_count: 3
user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36"
sslCertPath: "${SSL_CERT_PATH}"
sslKeyPath: "${SSL_KEY_PATH}"
rejectUnauthorized: true
timeout: 3000
plimit: 5
healthCheck:
  intervalMs: 5000
port: 9091
cache:
  enabled: ${CACHE_ENABLED}
  ttl: ${CACHE_TTL}
debug: ${DEBUG}
firstK: 2
strategy: "max_jussi_number"  # options: first, random, max_jussi_number, latest_version, lowest_latency, weighted
sticky: false
# weights:
#   "https://api.justyy.com": 3
#   "https://api2.justyy.com": 1
weighted_routing: false
circuitBreaker:
  enabled: true
  failureThreshold: 5
  cooldownMs: 30000
```

> Values written as `${VAR}` (for example `${STEEM_LB_VERSION}` or `${CACHE_ENABLED}`) are substituted from the matching environment variables when the config is loaded. Unquoted placeholders keep their YAML type, so `enabled: ${CACHE_ENABLED}` with `CACHE_ENABLED=true` becomes a real boolean, while quoted ones such as `version: "${STEEM_LB_VERSION}"` stay strings. See [setup-env.sh](./setup-env.sh) for the defaults.

### Configuration Options
- nodes: An array of API server URLs to which requests will be distributed. You can add or remove nodes as needed.
- rateLimit: Configuration for rate limiting.
- windowMs: Time window in milliseconds for the rate limit (e.g., 60000 ms = 1 minute).
- maxRequests: Maximum number of requests allowed in the time window.
- version: The version of the Steem Load Balancer.
- max_age: Cache duration for responses in seconds (GET).
- logging: Set to `false` to suppress routine application, health-check, retry, and request-body logs. Fatal startup and server lifecycle messages are still emitted.
- sslCertPath: Path to the SSL certificate file for HTTPS communication.
- sslKeyPath: Path to the SSL key file for HTTPS communication.
- user_agent: User Agent String in the Header to forward.
- min_blockchain_version: Min blockchain version number e.g. 0.23.0 to decide the validity of a node.
- max_payload_size: Max payload size.
- max_jussi_number_diff: The maximum number of blocks that a node may be behind the newest one.
- logging_max_body_len: Maximum number of request-body characters included in logs.
- retry_count: Maximum total forwarding attempts per request (at least one, even when set to `0`). Network errors, timeouts and HTTP 5xx responses retry on a healthy node not yet tried for the request, with 100ms between attempts. When every healthy node has been tried, network errors and timeouts may retry a tried node; HTTP 5xx responses are returned. HTTP 4xx and JSON-RPC errors in HTTP 200 responses are returned without retrying. POSTs can be replayed after ambiguous failures; use `1` to disable retries.
- rejectUnauthorized: Validate upstream TLS certificates. Default and shipped value: `true`. Setting this to `false` disables certificate verification and should only be used for explicitly trusted test/self-signed endpoints.
- timeout: Per-attempt fetch deadline in milliseconds, including receipt of the entire response body.
- plimit: Application-wide maximum concurrent background node checks. Each check sends two parallel HTTP requests; client request volume does not increase probe concurrency.
- healthCheck.intervalMs: Delay in milliseconds between completed background cycles. Default `5000`; must be positive.
- healthCheck.maxAgeMs: Maximum age of a successful probe result in milliseconds; must be positive. Defaults to `healthCheck.intervalMs + timeout * (2 * ceil(nodeCount / plimit) + 1)`, allowing for the remainder of the current probe cycle and the next full cycle. Expired results cannot be used by routing, cached affinity, or readiness checks.
- cache.enabled: Should we cache the chosen Node?
- cache.ttl: When cache.enabled, how many seconds before cache expires.
- debug: When `true`, the `Error` response header contains the forwarding error, if any.
- firstK: Number of fastest successful responders from the latest health-check cycle considered by the selection strategy. The shipped config uses `2`; it falls back to `1` when unset. Each cycle still checks every available node once.
- strategy: The strategy to pick the chosen node. This can be one of:
  - `first`: the first node that responds OK.
  - `random`: a random node among those that respond OK.
  - `max_jussi_number` (default): the node with the highest `jussi_num` (most up-to-date block height).
  - `latest_version`: the node running the newest blockchain version.
  - `lowest_latency`: the node that responded fastest during the health check.
  - `weighted`: a random node chosen with probability proportional to its configured `weights` (default 1 each).
- weights: Optional map of node URL to numeric weight, used by the `weighted` strategy and weighted routing. Higher weight receives more traffic; set a weight to `0` to drain a node.
- weighted_routing: When `true`, the order nodes are probed is biased by their `weights` even if `strategy` is not `weighted`. This mainly matters when `plimit` is smaller than the number of nodes (otherwise all nodes are probed concurrently and the `weighted` selection strategy does the real biasing). Default `false`; the `weighted` strategy enables it automatically.
- sticky: When `true`, all clients share the same chosen upstream node for the cache TTL (minimises node churn). When `false` (default) each client IP sticks to its own node.
- circuitBreaker.enabled: Enable the per-node circuit breaker. The code default is `false`; the shipped [config.yaml](./config.yaml) enables it. Open nodes are skipped by routing and background checks until their cooldown ends. If every healthy node is open, the breaker fails open and all of them stay routable; nodes that failed their latest health check are never routed.
- circuitBreaker.failureThreshold: Consecutive failed health checks or forwarding attempts before a node is ejected. Default `5`.
- circuitBreaker.cooldownMs: How long (ms) an ejected node stays out before a trial request is allowed. Default `30000`.
- headers: Per-node headers included in forwarded requests and both health-check requests. Shared-secret headers let downstream nodes identify trusted traffic and apply elevated (or exempt) rate-limit policies.

## API Endpoints
| Method | Path | Description |
| ------ | ---- | ----------- |
| `GET` / `POST` | `/` | Proxies the request to the chosen Steem RPC node. `GET` responses are augmented with diagnostic fields (`__server__`, `__stats__`, `__config__`, etc.). |
| `GET` | `/health` | Readiness from the current snapshot: HTTP 200 with `status: "OK"` when at least one fresh healthy node is routable, otherwise HTTP 503 with `status: "UNAVAILABLE"` (including startup). Returns `{ status, version, uptime, uptime_seconds, total_requests, nodes, healthy_nodes, last_health_check, circuit_breaker, timestamp }`. Not rate limited and never starts probes. |
| `GET` | `/version` | Returns the Load Balancer version: `{ version }`. Can be used as a lightweight process-liveness check independent of upstream availability. |
| `GET` | `/metrics` | Prometheus text-format metrics (request totals, per-node access/error counters, RPS windows, circuit-breaker state). Point a Prometheus scrape job at this path. |

Example:

```bash
curl -s http://127.0.0.1:9091/health | jq
```

```json
{
  "status": "OK",
  "version": "2026-01-14",
  "uptime": { "years": 0, "months": 0, "days": 0, "hours": 1, "minutes": 2, "seconds": 3 },
  "uptime_seconds": 3723,
  "total_requests": 1024,
  "nodes": ["https://api2.justyy.com", "https://api.justyy.com", "https://api.steemit.com"],
  "healthy_nodes": ["https://api2.justyy.com", "https://api.justyy.com", "https://api.steemit.com"],
  "last_health_check": "2026-01-14T11:06:28.781Z",
  "circuit_breaker": {},
  "timestamp": "2026-01-14T11:06:30.781Z"
}
```

Prometheus metrics:

```bash
curl -s http://127.0.0.1:9091/metrics
```

```text
# HELP steem_lb_requests_total Total proxied requests.
# TYPE steem_lb_requests_total counter
steem_lb_requests_total 1024
# HELP steem_lb_node_access_total Forwarding attempts routed to each node.
# TYPE steem_lb_node_access_total counter
steem_lb_node_access_total{server="https://api.steemit.com"} 512
# HELP steem_lb_requests_per_second Requests per second over rolling windows.
# TYPE steem_lb_requests_per_second gauge
steem_lb_requests_per_second{window="1min"} 3.2
```

## Installation
Clone the Repository:

```bash
git clone https://github.com/doctorlai/steem-load-balancer.git
cd steem-load-balancer
```

## Configure
Update the [config.yaml](./config.yaml) file with your desired nodes, rate limits, and SSL paths.

## Build the Docker Image
```bash
DOCKER_IMAGE=steem-load-balancer
STEEM_LB_PORT=9091

# Build the Docker image
docker build -t $DOCKER_IMAGE .
```

## Run the Server
```bash
docker run --name $DOCKER_IMAGE -p $STEEM_LB_PORT:9091 -v /root/.acme.sh/:/root/.acme.sh/ $DOCKER_IMAGE
```
![image](https://github.com/user-attachments/assets/ff6da76b-4506-4452-b742-04eeff7596b5)

## Build and Run
Use the following utility to build the docker and then start the server.

```bash
source ./setup-env.sh
./build.sh
./run.sh
```

And also, there are [stop](./stop.sh) and [restart](./restart.sh).

You can pass [./config.yaml](./config.yaml) to either [./run.sh](./run.sh) or [./restart.sh](./restart.sh). For example:

```bash
./restart.sh ./config.yaml
```

## Prebuilt Docker Image
A latest image is published to [Docker Hub](https://hub.docker.com/r/justyy/steem-load-balancer) by CI on pushes to `main`, using the `dockerhub` GitHub environment secrets `DOCKERHUB_USER` and `DOCKERHUB_PASSWORD`.

```bash
docker pull justyy/steem-load-balancer:latest
```

Then:

```bash
# Run the steem load balancer node with restart policy
STEEM_LB_PORT=443
RETRY_COUNT=3

docker run \
    -e NODE_ENV=production \
    -e SSL_CERT_PATH=$SSL_CERT_PATH \
    -e SSL_KEY_PATH=$SSL_KEY_PATH \
    -e STEEM_LB_VERSION=$STEEM_LB_VERSION \
    -e DEBUG=false \
    --name steem-load-balancer \
    --restart on-failure:$RETRY_COUNT \
    -p $STEEM_LB_PORT:9091 \
    -v /root/.acme.sh/:/root/.acme.sh/ \
    justyy/steem-load-balancer:latest

## or tag the image with the local name that the scripts use
source ./setup-env.sh
docker tag justyy/steem-load-balancer:latest $DOCKER_IMAGE
./run.sh # or ./restart.sh
```

## Docker Compose (Optional)
Use Docker Compose to build and run the load balancer:

```bash
source ./setup-env.sh
docker compose up --build -d
```

This will build and start the steem load balancer.

To view the logs, run:

```bash
docker compose logs -f
```

To restart the Compose service, run:

```bash
docker compose down  # Stop the containers
docker compose up -d  # Start the containers in detached mode
```

Or simply:

```bash
docker compose restart steem_lb
```

## Tests
Use the following script i.e. [integration-tests.sh](./tests/integration-tests.sh) to perform a basic integration test - it builds the Docker image, starts the server locally, sends a request, and verifies that the response has a 'status' of 'OK' with a status code of 200.

```bash
source ./setup-env.sh
## on success, exit code is 0.
## on failure, exit code is 1.
./tests/integration-tests.sh
```

Use [integration-tests-docker-compose.sh](./tests/integration-tests-docker-compose.sh) to test the Steem Load Balancer via [Docker Compose](./docker-compose.yml).

## Unit Tests
Run `npm test` or `npm run test` to run the unit tests on the project.

## Test Coverage
Run `npm run coverage` to generate a local report and enforce these global minimums:

| Statements | Branches | Functions | Lines |
| ---------- | -------- | --------- | ----- |
| 85% | 80% | 88% | 85% |

## Development
Install dependencies with `npm ci`, then use the scripts below. Run `npm run check` before pushing - it mirrors the CI pipeline.

| Script | Description |
| ------ | ----------- |
| `npm start` | Start the load balancer (`node src/index.js`). |
| `npm run dev` | Start with auto-reload on file changes (`node --watch`). |
| `npm run build` | Validate syntax for all shipped JavaScript files. |
| `npm run build:docker` | Build the local `steem-load-balancer` Docker image. |
| `npm run build:site` | Build the tutorial site in `dist/site/`. |
| `npm test` | Run the unit test suite (Jest). |
| `npm run test:watch` | Run tests in watch mode. |
| `npm run test:integration` | Run the primary Docker integration test. |
| `npm run coverage` | Run tests, produce coverage, and enforce thresholds. |
| `npm run lint` | Lint with ESLint (fails on any warning). |
| `npm run lint:fix` | Lint and auto-fix. |
| `npm run format` | Check formatting with Prettier. |
| `npm run format:fix` | Reformat the code with Prettier. |
| `npm run audit` | Check all dependencies for high-severity vulnerabilities. |
| `npm run check` | Run lint, formatting, coverage, build, and dependency audit. |
| `npm run ci` | Run the complete CI validation (`npm run check`). |

```bash
npm ci
npm run check
```

## Tools
Tools are placed at [./tools](./tools/) directory.

## Tutorial Site
On pushes to `main`, CI publishes the [tutorial](https://doctorlai.github.io/steem-load-balancer/) in [./docs](./docs/). To turn Google AdSense on or off, or to change its client ID, edit [docs/site.json](./docs/site.json).

## View the Logs
```bash
docker logs -f steem-load-balancer
```

## SSL Configuration
If you have SSL certificates, provide the paths in the [config.yaml](./config.yaml) file. If SSL is not configured or the certificate files are missing, the server will default to HTTP. With a self-signed certificate, set `HEALTHCHECK_ALLOW_SELF_SIGNED=true` in the container so that the Docker health check accepts it.

## Rate Limiting
The rate limiting configuration prevents abuse by restricting the number of requests a user can make within a given time window. Adjust the rateLimit settings in [config.yaml](./config.yaml) as needed.

## Logging
Routine logging is enabled unless `logging` is set to `false` in [config.yaml](./config.yaml). When enabled, POST request bodies are truncated to `logging_max_body_len` characters but may still contain sensitive data; disable logging when request content should not be recorded.

## Statistics
On the GET requests, the response JSON will show some additional data including statistics (including Uptime, Access Counters, Error Counters, Not Chosen Counters and Jussi Behind Counters):

See [a sample JSON response](./example-response.json) for sending a GET to the STEEM RPC Load Balancer.

## Running without Container
Port 9091 is the port number used in the container. However this can be changed in [config.yaml](./config.yaml). This is useful if you want to run the node directly e.g:

```bash
node src/index.js
```

## Troubleshooting
- Port 443 is already taken: Ensure no other process is using port 443. Use sudo lsof -i :443 to check. Change the port in the configuration if needed.
- SSL Certificate Issues: Ensure the SSL certificate and key files are in the correct format and paths are correctly specified.

## Choose a "stable" RPC node in your Steem App by using the Load Balancer Node
See [this post](https://steemit.com/steem/@justyy/choose-a-stable-rpc-node-in-your-steem-app-by-using-the-load-balancer-node).

### Example: Dynamic RPC Node Selection with Fallback
```python
load_balancing_nodes = [
    "https://api.steemyy.com",
    "https://api2.steemyy.com",
    "https://steem.justyy.com"
]

def node_rotator(nodes):
    """Infinite generator that yields nodes in round-robin."""
    while True:
        for node in nodes:
            yield node

def fetch_from_load_balancer(node):
    """Optional preprocessing, health check, or logging."""
    print(f"Selected node: {node}")
    return node

node_gen = node_rotator(load_balancing_nodes)
node = fetch_from_load_balancer(next(node_gen))

## Replace with your actual app loop condition
while True:
    try:
        # use the node in your API calls
        pass
    except Exception as e:
        print(f"Node error: {e}, switching node...")
        node = fetch_from_load_balancer(next(node_gen))
```

With this setup, your app will:
- Always start with a healthy RPC node
- Automatically switch to a new one if the current node fails
- This approach provides better stability and resilience compared to relying on a single hardcoded RPC endpoint.

## NODE_ENV
Setting NODE_ENV to "production" (by default) or "development".

![image](https://github.com/user-attachments/assets/58c343b9-0862-4560-91bd-e2b7cfd276f6)

## License
This project is licensed under the [MIT License](./LICENSE).

See the [changelog](./CHANGELOG.md), [security policy](./SECURITY.md),
[support guide](./SUPPORT.md), and [privacy notice](./PRIVACY.md) for project
policies and release history.

## Contributing?
Contributions are absolutely welcome! Please follow the guidance [here](./CONTRIBUTING.md) and [CODE OF CONDUCT](./CODE_OF_CONDUCT.md)

## Sibling Projects
- [steem-proxy-cloudflare](https://github.com/DoctorLai/steem-proxy-cloudflare)

## Support me
If you like this and want to support me in continuous development, you can do the following:
- [Buy me a coffee](https://www.buymeacoffee.com/y0BtG5R)
- [Sponsor me](https://github.com/sponsors/DoctorLai)
- [Vote me as a witness](https://steemyy.com/witness-voting/?witness=justyy&action=approve)
- [Set me a Witness Proxy if you are too lazy to vote](https://steemyy.com/witness-voting/?witness=justyy&action=proxy)

<a rel="nofollow" href="https://www.buymeacoffee.com/y0BtG5R" target="_blank"><img src="https://user-images.githubusercontent.com/1764434/161362754-c45a85d3-5c80-4e10-b05c-62af49291d0b.png" alt="Buy me a Coffee"/></a>
