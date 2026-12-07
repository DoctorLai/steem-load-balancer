import { performance } from "perf_hooks";
import { limitStringMaxLength, log, sleep } from "./functions.js";

// const fetch = (...args) => import("node-fetch").then((module) => module.default(...args));
import fetch from "node-fetch";

async function fetchWithTimeout(url, options = {}, timeout = 5000) {
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const start = performance.now();
    const response = await fetch(url, { ...options, signal });
    // Keep the deadline active until the entire body has been received.
    const data = await response.text();
    const latency = performance.now() - start;
    return { response, data, latency };
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Fetch request to ${url} timed out after ${timeout} ms`, {
        cause: err,
      });
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

// Forward GET request to the chosen node
async function forwardRequestGET(
  apiURL,
  { agent, timeout, retry_count, user_agent, headers, logger = log } = {},
) {
  // Always attempt at least once, even if retry_count is 0 or unset, so the
  // caller never receives an `undefined` result from an empty loop.
  const attempts = Math.max(1, retry_count ?? 1);
  for (let i = 0; i < attempts; ++i) {
    try {
      logger(`GET: Forwarding to ${apiURL}`);
      const {
        response: res,
        data,
        latency,
      } = await fetchWithTimeout(
        apiURL,
        {
          method: "GET",
          cache: "no-cache",
          mode: "cors",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": user_agent,
            ...headers,
          },
          redirect: "follow",
          agent,
        },
        timeout,
      );
      logger(`Status: ${res.status} Latency: ${latency}ms`);
      return { statusCode: res.status, data };
    } catch (error) {
      if (i < attempts - 1) {
        logger(`Retrying ${apiURL}, attempt ${i + 1}`);
        await sleep(100);
        continue;
      }
      throw error;
    }
  }
}

// Forward POST request to the chosen node
async function forwardRequestPOST(
  apiURL,
  body,
  {
    agent,
    timeout,
    retry_count,
    user_agent,
    logging_max_body_len,
    headers,
    logger = log,
  } = {},
) {
  // Always attempt at least once, even if retry_count is 0 or unset.
  const attempts = Math.max(1, retry_count ?? 1);
  for (let i = 0; i < attempts; ++i) {
    try {
      logger(
        `POST: Forwarding to ${apiURL}, body=${limitStringMaxLength(body, logging_max_body_len)}`,
      );
      const {
        response: res,
        data,
        latency,
      } = await fetchWithTimeout(
        apiURL,
        {
          method: "POST",
          cache: "no-cache",
          mode: "cors",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": user_agent,
            ...headers,
          },
          redirect: "follow",
          body: body,
          agent,
        },
        timeout,
      );
      logger(`Status: ${res.status} Latency: ${latency}ms`);
      return { statusCode: res.status, data };
    } catch (error) {
      if (i < attempts - 1) {
        logger(`Retrying ${apiURL}, attempt ${i + 1}`);
        await sleep(100);
        continue;
      }
      throw error;
    }
  }
}

export { fetchWithTimeout, forwardRequestGET, forwardRequestPOST };
