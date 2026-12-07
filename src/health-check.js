import { performance } from "perf_hooks";

import { fetchWithTimeout } from "./network.js";
import {
  log,
  compareVersion,
  isObjectEmptyOrNullOrUndefined,
} from "./functions.js";

// Build the `getServerData` health-check function bound to the supplied
// dependencies. The returned function probes a single node, validating its
// version and jussi number, and updates the shared counters accordingly.
function createGetServerData({
  agent,
  timeout,
  userAgent,
  minBlockchainVersion,
  maxJussiNumberDiff,
  headers = {},
  counters,
  logger = log,
}) {
  return async function getServerData(server, { signal } = {}) {
    const startTime = performance.now();
    const controller = new AbortController();
    const probeSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const probe = async (method, label, body) => {
      try {
        const result = await fetchWithTimeout(
          server,
          {
            method,
            cache: "no-cache",
            mode: "cors",
            redirect: "follow",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": userAgent,
              ...headers[server],
            },
            body,
            agent,
            signal: probeSignal,
          },
          timeout,
        );
        return {
          ...result,
          json: result.response.ok ? JSON.parse(result.data) : null,
        };
      } catch (error) {
        throw new Error(
          `Server ${server} (${label}) request failed: ${error.message}`,
          { cause: error },
        );
      }
    };
    const probes = [
      probe(
        "POST",
        "version",
        JSON.stringify({
          id: 0,
          jsonrpc: "2.0",
          method: "call",
          params: ["login_api", "get_version", []],
        }),
      ),
      probe("GET", "jussi_number"),
    ];

    try {
      const [
        {
          response: versionResponse,
          json: jsonResponse,
          latency: versionLatency,
        },
        { response: jussiResponse, json: jussi, latency: jussiLatency },
      ] = await Promise.all(probes);

      const latencyMs = performance.now() - startTime;
      logger(
        `Server ${server} Latency: ${latencyMs.toFixed(2)} ms (version: ${versionLatency} ms, jussi: ${jussiLatency} ms)`,
      );

      if (!versionResponse.ok) {
        let err_msg = `Server ${server} (version) responded with status: ${versionResponse.status}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }

      if (!jussiResponse.ok) {
        let err_msg = `Server ${server} (jussi_number) responded with status: ${jussiResponse.status}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }

      if (
        isObjectEmptyOrNullOrUndefined(jsonResponse) ||
        isObjectEmptyOrNullOrUndefined(jsonResponse["result"])
      ) {
        let err_msg = `Server ${server} Invalid version response: ${JSON.stringify(jsonResponse)}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }

      const blockchain_version = jsonResponse["result"]["blockchain_version"];
      if (compareVersion(blockchain_version, minBlockchainVersion) == -1) {
        let err_msg = `Server ${server} version = ${blockchain_version}: but min version is ${minBlockchainVersion}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }

      if (isObjectEmptyOrNullOrUndefined(jussi)) {
        let err_msg = `Server ${server} Invalid jussi response: ${JSON.stringify(jussi)}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }
      if (jussi["status"] !== "OK") {
        let err_msg = `Server ${server} Jussi Status != "OK": ${JSON.stringify(jussi)}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }
      const rawJussiNumber = jussi["jussi_num"];
      logger(`Server ${server} jussi_number: ${rawJussiNumber}`);
      // Accept integers or digit strings only; NaN would poison maxJussi.
      const jussi_number = /^\d+$/.test(String(rawJussiNumber))
        ? Number(rawJussiNumber)
        : NaN;
      if (!Number.isSafeInteger(jussi_number)) {
        let err_msg = `Server ${server} Invalid jussi_number: ${JSON.stringify(rawJussiNumber)}`;
        logger(err_msg);
        await counters.incrementNotChosen(server);
        throw new Error(err_msg);
      }

      if (jussi_number === 20000000) {
        let err_msg = `Server ${server} Invalid jussi_number value (20000000): ${jussi_number}`;
        await counters.incrementJussiBehind(server);
        throw new Error(err_msg);
      }

      await counters.updateMaxJussi(jussi_number);

      if (counters.maxJussi > jussi_number + maxJussiNumberDiff) {
        let err_msg = `Server ${server} is too far behind: jussi_number ${jussi_number} vs latest ${counters.maxJussi} - diff ${counters.maxJussi - jussi_number}`;
        logger(err_msg);
        await counters.incrementJussiBehind(server);
        throw new Error(err_msg);
      }

      logger(
        `Tested OK: Server ${server} version=${blockchain_version}, jussi_number=${jussi_number}`,
      );
      return { server, version: jsonResponse, jussi_number, latencyMs };
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      if (
        error.name === "AbortError" ||
        error.cause?.name === "AbortError" ||
        error.message.includes("timed out")
      ) {
        await counters.incrementTimedOut(server);
      }
      throw error;
    } finally {
      controller.abort();
      // Do not release the node's concurrency slot with a sibling probe alive.
      await Promise.allSettled(probes);
    }
  };
}

// Probe every node in the background and keep the latest healthy results in
// response order. Cycles never overlap and share one concurrency limiter, so
// client traffic never adds health-check load.
function createHealthMonitor({
  nodes,
  getServerData,
  createLimit,
  circuitBreaker,
  orderNodes = (available) => available,
  isNodeEligible = () => true,
  intervalMs = 5000,
  maxAgeMs = 15000,
  now = Date.now,
  logger = log,
}) {
  for (const [name, value] of Object.entries({ intervalMs, maxAgeMs })) {
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`healthCheck.${name} must be a positive number.`);
    }
  }

  let snapshot = [];
  let limiterPromise;
  let refreshPromise;
  let cycleController;
  let timer;
  let started = false;
  let stopped = false;
  let lastCompletedAt = null;

  // Fresh probe-healthy nodes, minus open circuits. The breaker fails open
  // when every fresh node is open, so breakers alone never stall routing.
  function getHealthyNodes() {
    const timestamp = now();
    const fresh = snapshot
      .filter(({ checkedAt }) => timestamp - checkedAt < maxAgeMs)
      .map(({ node }) => node);
    const eligible = fresh.filter(isNodeEligible);
    const available = new Set(
      circuitBreaker.filterAvailable(eligible.map((node) => node.server)),
    );
    return eligible.filter((node) => available.has(node.server));
  }

  function refresh() {
    if (refreshPromise) {
      return refreshPromise;
    }
    if (stopped) {
      return Promise.reject(new Error("Health monitor is stopped."));
    }

    cycleController = new AbortController();
    const { signal } = cycleController;
    refreshPromise = (async () => {
      const limit = await (limiterPromise ??=
        Promise.resolve().then(createLimit));
      const results = [];
      const available = circuitBreaker.filterAvailable(nodes);
      const availableSet = new Set(available);
      await Promise.all(
        orderNodes(available).map((server) =>
          limit(async () => {
            if (signal.aborted) {
              return;
            }
            try {
              const node = await getServerData(server, { signal });
              if (signal.aborted) {
                return;
              }
              results.push({ node, checkedAt: now() });
              circuitBreaker.recordSuccess(server);
            } catch (error) {
              if (signal.aborted) {
                return;
              }
              // Stop routing to a failed node now, not at the end of the cycle.
              snapshot = snapshot.filter(
                (entry) => entry.node.server !== server,
              );
              circuitBreaker.recordFailure(server);
              logger(`Health check failed for ${server}: ${error.message}`);
            }
          }),
        ),
      );
      if (!signal.aborted) {
        const timestamp = now();
        const skipped = snapshot.filter(
          ({ node, checkedAt }) =>
            !availableSet.has(node.server) && timestamp - checkedAt < maxAgeMs,
        );
        snapshot = [...results, ...skipped];
        lastCompletedAt = now();
      }
    })()
      .catch((error) => {
        snapshot = [];
        throw error;
      })
      .finally(() => {
        refreshPromise = undefined;
        cycleController = undefined;
      });
    return refreshPromise;
  }

  function start() {
    if (started) {
      return refreshPromise ?? Promise.resolve();
    }
    started = true;
    stopped = false;
    const run = async () => {
      try {
        await refresh();
      } catch (error) {
        logger(`Health check cycle failed: ${error.message}`);
      } finally {
        if (started) {
          timer = setTimeout(run, intervalMs);
          timer.unref();
        }
      }
    };
    return run();
  }

  function stop() {
    started = false;
    stopped = true;
    clearTimeout(timer);
    cycleController?.abort();
    snapshot = [];
    return refreshPromise ?? Promise.resolve();
  }

  return {
    getHealthyNodes,
    refresh,
    start,
    stop,
    get lastCompletedAt() {
      return lastCompletedAt;
    },
  };
}

export { createGetServerData, createHealthMonitor };
