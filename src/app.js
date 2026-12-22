import { Mutex } from "async-mutex";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import https from "https";
import compression from "compression";
import helmet from "helmet";
import { StatusCodes } from "http-status-codes";

import {
  shuffle,
  sleep,
  log as defaultLog,
  secondsToTimeDict,
  isObjectEmptyOrNullOrUndefined,
} from "./functions.js";

import { forwardRequestPOST, forwardRequestGET } from "./network.js";
import {
  chooseNode as defaultChooseNode,
  getStrategyByName,
} from "./choose-node.js";
import { Counters } from "./counters.js";
import { createGetServerData, createHealthMonitor } from "./health-check.js";
import { CircuitBreaker } from "./circuit-breaker.js";
import { weightedShuffle, computeCacheKey } from "./routing.js";
import { renderPrometheusMetrics } from "./metrics.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36";

// Build the Express application from a parsed configuration object. The server
// (HTTP/HTTPS listener, signal handlers) is intentionally *not* created here so
// that the whole request pipeline can be exercised with supertest.
//
// Network-facing collaborators (`getServerData`, `forwardGET`, `forwardPOST`,
// `createLimit`) can be injected via `deps`, which is what the unit tests use to
// avoid real HTTP traffic.
function createApp(config, deps = {}) {
  const {
    counters = new Counters(),
    startTime = new Date(),
    circuitBreaker = new CircuitBreaker(config.circuitBreaker ?? {}),
    // Match Node's global agent: reuse connections and expire idle sockets.
    agent = new https.Agent({
      keepAlive: true,
      scheduling: "lifo",
      timeout: 5000,
      rejectUnauthorized: config.rejectUnauthorized ?? true,
    }),
    getServerData,
    forwardGET = forwardRequestGET,
    forwardPOST = forwardRequestPOST,
    chooseNodeFn = defaultChooseNode,
    createLimit,
    log = defaultLog,
  } = deps;
  const logger = config.logging === false ? () => {} : log;

  // Derived configuration.
  const timeout = config.timeout ?? 3000;
  const firstK = config.firstK ?? 1;
  const strategyName = config.strategy ?? "max_jussi_number";
  const weights = config.weights ?? {};
  const strategy = getStrategyByName(strategyName, { weights });

  const cache = config.cache ?? { enabled: false, ttl: 3 };
  const cacheEnabled = cache.enabled ?? false;
  const cacheMaxAge = cache.ttl ?? 3;
  const sticky = config.sticky === true || cache.sticky === true;
  // Weighted routing biases the *order* nodes are probed by their weight. This
  // is most effective when `plimit` is smaller than the node count (so probe
  // submission order matters); with a high `plimit` the dominant weighting
  // comes from the `weighted` selection strategy itself. Enabled automatically
  // for the `weighted` strategy, or explicitly via `weighted_routing: true`.
  const weightedRouting =
    config.weighted_routing === true || strategyName === "weighted";

  const user_agent = config.user_agent ?? DEFAULT_USER_AGENT;
  const max_jussi_number_diff = config.max_jussi_number_diff ?? 100;
  const min_blockchain_version = config.min_blockchain_version ?? "0.23.0";
  const proxy_version = config.version ?? "NA";
  const logging_max_body_len = config.logging_max_body_len ?? 100;
  const retry_count = config.retry_count ?? 3;
  const nodes = config.nodes ?? [];
  const rateLimitConfig = config.rateLimit ?? {
    windowMs: 60000,
    maxRequests: 100,
  };

  const cacheLastNode = new Map();
  const mutexCacheLastNode = new Mutex();

  const resolvedGetServerData =
    getServerData ??
    createGetServerData({
      agent,
      timeout,
      userAgent: user_agent,
      minBlockchainVersion: min_blockchain_version,
      maxJussiNumberDiff: max_jussi_number_diff,
      headers: config.headers ?? {},
      counters,
      logger,
    });

  const resolvedCreateLimit =
    createLimit ??
    (async () => {
      const pLimit = (await import("p-limit")).default;
      return pLimit(config.plimit ?? 5);
    });

  const healthCheckIntervalMs = config.healthCheck?.intervalMs ?? 5000;
  const healthMonitor = createHealthMonitor({
    nodes,
    getServerData: resolvedGetServerData,
    createLimit: resolvedCreateLimit,
    circuitBreaker,
    orderNodes: (available) =>
      weightedRouting
        ? weightedShuffle(available, weights)
        : shuffle(available),
    intervalMs: healthCheckIntervalMs,
    maxAgeMs:
      config.healthCheck?.maxAgeMs ??
      healthCheckIntervalMs +
        timeout * (2 * Math.ceil(nodes.length / (config.plimit ?? 5)) + 1),
    isNodeEligible: (node) =>
      counters.maxJussi - node.jussi_number <= max_jussi_number_diff,
    logger,
  });
  // Requests that arrive before the first cycle finishes wait for it once.
  const initialHealthCheck = healthMonitor.start();
  const getHealthyNodes = () => healthMonitor.getHealthyNodes();

  const app = express();

  // Enable CORS for all origins.
  app.use(cors());
  // Reduce bandwidth usage and speed up responses.
  app.use(compression());
  // Protect against common vulnerabilities like XSS and clickjacking.
  app.use(helmet());

  // Lightweight operational endpoints. Registered before the rate limiter and
  // body parser so orchestrators and monitors can probe them cheaply without
  // being throttled or counted as proxied blockchain requests.
  app.get("/health", (req, res) => {
    const now = new Date();
    const uptimeSeconds = Math.floor((now - startTime) / 1000);
    const healthyNodes = getHealthyNodes().map((node) => node.server);
    res.setHeader("Cache-Control", "no-store");
    res.status(healthyNodes.length > 0 ? 200 : 503).json({
      status: healthyNodes.length > 0 ? "OK" : "UNAVAILABLE",
      version: proxy_version,
      uptime: secondsToTimeDict(uptimeSeconds),
      uptime_seconds: uptimeSeconds,
      total_requests: counters.total,
      nodes,
      healthy_nodes: healthyNodes,
      last_health_check:
        healthMonitor.lastCompletedAt === null
          ? null
          : new Date(healthMonitor.lastCompletedAt).toISOString(),
      circuit_breaker: circuitBreaker.getState(),
      timestamp: now.toISOString(),
    });
  });

  app.get("/version", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ version: proxy_version });
  });

  // Prometheus scrape endpoint.
  app.get("/metrics", (req, res) => {
    res.setHeader("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(
      renderPrometheusMetrics(counters, {
        startTimeMs: startTime.getTime(),
        circuitBreaker,
      }),
    );
  });

  app.head("/", (req, res, next) => {
    req.method = "GET";
    next();
  });

  // Track request rate and force JSON parsing for every request.
  app.use((req, res, next) => {
    counters.recordRequest();
    req.headers["content-type"] = "application/json";
    next();
  });

  app.use(express.json({ limit: config.max_payload_size }));

  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
      logger(`Invalid JSON received from ${req.ip}`);
      return res.status(400).json({ error: "Invalid JSON" });
    }
    next(err);
  });

  const limiter = rateLimit({
    windowMs: rateLimitConfig.windowMs,
    max: rateLimitConfig.maxRequests,
    message: { error: "Too Many Requests", errorCode: 429 },
    headers: true,
  });
  app.use(limiter);

  // Main proxy handler.
  app.all("/", async (req, res) => {
    const ip = req.ip || req.headers["x-forwarded-for"] || "Unknown IP";
    const method = req.method.toUpperCase();

    if (method !== "GET" && method !== "POST") {
      return res.status(405).json({ error: "Method Not Allowed" });
    }

    await initialHealthCheck;

    let chosenNode = null;
    let candidates = null;
    const attemptedNodes = new Set();
    // Prefer healthy nodes not yet tried for this request; tried nodes are
    // reused only when allowed and no untried node remains.
    const selectNode = async ({ allowAttempted = false } = {}) => {
      const healthy = getHealthyNodes();
      const untried = healthy.filter(
        (node) => !attemptedNodes.has(node.server),
      );
      const pool = untried.length > 0 || !allowAttempted ? untried : healthy;
      try {
        return await chooseNodeFn(
          pool.map((node) => Promise.resolve(node)),
          firstK,
          strategy,
        );
      } catch (error) {
        logger(`Error choosing node: ${error.message}`);
        return null;
      }
    };

    const cacheKey = computeCacheKey({
      sticky,
      ip,
      method,
      path: req.path,
    });

    if (cacheEnabled && cacheLastNode.has(cacheKey)) {
      const cachedNode = cacheLastNode.get(cacheKey);
      if (Date.now() - cachedNode.timestamp < cacheMaxAge * 1000) {
        const healthyNode = getHealthyNodes().find(
          (node) => node.server === cachedNode.server,
        );
        if (!healthyNode) {
          logger(`Cached node is unhealthy, skipping: ${cachedNode.server}`);
          cacheLastNode.delete(cacheKey);
        } else {
          logger(`Using cached node: ${cachedNode.server}`);
          chosenNode = { ...healthyNode, timestamp: cachedNode.timestamp };
        }
      }
    }

    if (chosenNode == null) {
      const result = await selectNode();

      if (!result || !result.selected) {
        res.status(503).json({ error: "Failed to choose node" });
        return;
      }

      chosenNode = { ...result.selected, timestamp: Date.now() };
      candidates = result.candidates;
    }

    logger(`Current Max Jussi: ${counters.maxJussi}`);
    let data;
    let result;
    let forwardingError;
    const attempts = Math.max(1, retry_count);

    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) {
        // Network errors and timeouts may retry a tried node; 5xx may not.
        const next = await selectNode({
          allowAttempted: forwardingError !== undefined,
        });
        if (!next?.selected) {
          break;
        }
        chosenNode = { ...next.selected, timestamp: Date.now() };
        candidates = next.candidates;
        logger(`Retrying on ${chosenNode.server}, attempt ${attempt + 1}`);
        await sleep(100);
      }

      if (
        isObjectEmptyOrNullOrUndefined(chosenNode.server) ||
        isObjectEmptyOrNullOrUndefined(chosenNode.version) ||
        isObjectEmptyOrNullOrUndefined(chosenNode.jussi_number)
      ) {
        logger(`Invalid chosen node: ${chosenNode.server}`);
        res.status(StatusCodes.INTERNAL_SERVER_ERROR).json({
          error: "No valid node found [server, version, jussi_number]",
        });
        return;
      }
      logger(
        `Chosen Node: ${chosenNode.server} with jussi_number ${chosenNode.jussi_number}`,
      );
      if (attempt === 0) {
        await counters.incrementTotal();
      }
      await counters.incrementAccess(chosenNode.server);
      attemptedNodes.add(chosenNode.server);
      result = undefined;
      forwardingError = undefined;
      try {
        const options = {
          agent,
          timeout,
          retry_count: 1,
          user_agent,
          logging_max_body_len,
          headers: config.headers?.[chosenNode.server] || {},
          logger,
        };
        result =
          method === "GET"
            ? await forwardGET(chosenNode.server, options)
            : await forwardPOST(
                chosenNode.server,
                JSON.stringify(req.body),
                options,
              );
        if (!result) {
          throw new Error("Upstream returned an empty forwarding result");
        }
      } catch (error) {
        forwardingError = error;
        logger(
          `Error forwarding request to ${chosenNode.server}: ${error.message}`,
        );
      }

      if (
        forwardingError ||
        isObjectEmptyOrNullOrUndefined(result?.statusCode) ||
        result.statusCode >= 500
      ) {
        if (!forwardingError) {
          logger(
            `Error forwarding request to ${chosenNode.server}: upstream status ${result?.statusCode}`,
          );
        }
        await counters.incrementError(chosenNode.server);
        circuitBreaker.recordFailure(chosenNode.server);
        cacheLastNode.delete(cacheKey);
      } else {
        circuitBreaker.recordSuccess(chosenNode.server);
        if (cacheEnabled) {
          await mutexCacheLastNode.runExclusive(() => {
            cacheLastNode.set(cacheKey, chosenNode);
          });
        }
        break;
      }
    }

    res.setHeader("IP", ip);
    res.setHeader("Server", chosenNode.server);
    res.setHeader("Version", JSON.stringify(chosenNode.version));
    res.setHeader("LoadBalancerVersion", proxy_version);
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (method === "GET" && typeof config.max_age !== "undefined") {
      res.setHeader("Cache-Control", "max-age=" + config.max_age);
    }

    if (forwardingError || !result) {
      // A plain Error, such as a timeout, would serialize to {}.
      const error = { ...forwardingError, message: forwardingError?.message };
      data = {
        status_code: 500,
        error,
        __load_balancer_version__: proxy_version,
      };
      if (config.debug === true) {
        res.setHeader("Error", JSON.stringify(error));
      }
    } else {
      try {
        data = JSON.parse(result.data);
      } catch {
        data = {
          raw: result.data,
          warning: "Upstream did not return JSON",
        };
      }
      if (method === "GET") {
        // GET responses are augmented below, which requires an object.
        if (data === null || typeof data !== "object") {
          data = {
            raw: result.data,
            warning: "Upstream did not return a JSON object",
          };
        }
        data["status_code"] = result.statusCode;
      }
    }

    const currentDate = new Date();
    const differenceInSeconds = Math.floor((currentDate - startTime) / 1000);
    const diff = secondsToTimeDict(differenceInSeconds);

    if (method === "GET") {
      data["__server__"] = chosenNode.server;
      data["__version__"] = chosenNode.version;
      data["__selected__"] = chosenNode;
      data["__servers__"] = config.nodes;
      data["__ip__"] = ip;
      data["__config__"] = {
        strategy: strategyName,
        firstK,
        timeout,
        user_agent,
        min_blockchain_version,
        max_jussi_number_diff,
        cache_enabled: cacheEnabled,
        cache_ttl: cacheMaxAge,
        sticky,
        weighted_routing: weightedRouting,
        circuit_breaker_enabled: circuitBreaker.enabled,
      };
      data["__first_k_candidates__"] = candidates;
      data["__load_balancer_version__"] = proxy_version;

      const rpsStats = counters.calculateRPS();
      data["__stats__"] = {
        total: counters.total,
        rps:
          differenceInSeconds > 0
            ? parseFloat((counters.total / differenceInSeconds).toFixed(2))
            : 0,
        rps_stats: {
          "1min": rpsStats["1min"],
          "5min": rpsStats["5min"],
          "15min": rpsStats["15min"],
        },
        rate_limit: {
          windowMs: rateLimitConfig.windowMs,
          maxRequests: rateLimitConfig.maxRequests,
        },
        seconds: differenceInSeconds,
        uptime: {
          startTime,
          currentTime: currentDate,
          seconds: diff.seconds,
          minutes: diff.minutes,
          hours: diff.hours,
          days: diff.days,
          month: diff.months,
          year: diff.years,
        },
        access_counters: counters.getAccessPercentages(),
        error_counters: counters.getErrorPercentages(),
        not_chosen_counters: counters.getNotChosen(),
        jussi_behind_counters: counters.getJussiBehind(),
        timed_out_counters: counters.getTimedOut(),
        circuit_breaker: circuitBreaker.getState(),
      };
    }

    if (isObjectEmptyOrNullOrUndefined(result)) {
      res.status(500).json(data);
      return;
    }
    if (isObjectEmptyOrNullOrUndefined(result.statusCode)) {
      res.status(500).json(data);
      return;
    }
    res.status(result.statusCode).json(data);
  });

  // Expose runtime state for the bootstrap and for tests.
  app.locals.counters = counters;
  app.locals.startTime = startTime;
  app.locals.circuitBreaker = circuitBreaker;
  app.locals.config = config;
  app.locals.healthMonitor = healthMonitor;
  app.locals.agent = agent;

  return app;
}

export { createApp, DEFAULT_USER_AGENT };
