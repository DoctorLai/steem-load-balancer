import {
  createGetServerData,
  createHealthMonitor,
} from "../src/health-check.js";
import { CircuitBreaker } from "../src/circuit-breaker.js";

jest.mock("../src/network.js", () => ({
  fetchWithTimeout: jest.fn(),
}));
jest.mock("../src/functions.js", () => {
  const actual = jest.requireActual("../src/functions.js");
  return { ...actual, log: jest.fn() };
});

import { fetchWithTimeout } from "../src/network.js";
import { Counters } from "../src/counters.js";

const SERVER = "https://node.example.com";
const TIMEOUT = 5000;
const MIN_VERSION = "0.23.0";
const MAX_JUSSI_DIFF = 100;

function makeCounters() {
  const counters = new Counters();
  jest.spyOn(counters, "incrementNotChosen");
  jest.spyOn(counters, "incrementJussiBehind");
  jest.spyOn(counters, "incrementTimedOut");
  jest.spyOn(counters, "updateMaxJussi");
  return counters;
}

function makeGetServerData(counters, overrides = {}) {
  return createGetServerData({
    agent: false,
    timeout: TIMEOUT,
    userAgent: "jest-agent",
    minBlockchainVersion: MIN_VERSION,
    maxJussiNumberDiff: MAX_JUSSI_DIFF,
    counters,
    ...overrides,
  });
}

function makeVersionProbe(version = "0.23.1") {
  return {
    response: { ok: true },
    data: JSON.stringify({
      result: { blockchain_version: version },
    }),
    latency: 10,
  };
}

function makeJussiProbe(jussiNum = 1000200) {
  return {
    response: { ok: true },
    data: JSON.stringify({
      status: "OK",
      jussi_num: jussiNum,
    }),
    latency: 8,
  };
}

describe("createGetServerData", () => {
  let counters;
  let getServerData;

  beforeEach(() => {
    jest.clearAllMocks();
    counters = makeCounters();
    getServerData = makeGetServerData(counters);
  });

  test("returns server info on a fully successful probe", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce(makeJussiProbe());

    const result = await getServerData(SERVER);

    expect(result.server).toBe(SERVER);
    expect(result.jussi_number).toBe(1000200);
    expect(typeof result.latencyMs).toBe("number");
    expect(counters.incrementTimedOut).not.toHaveBeenCalled();
    expect(counters.incrementNotChosen).not.toHaveBeenCalled();
    expect(counters.incrementJussiBehind).not.toHaveBeenCalled();
  });

  test("sends per-node authentication headers on both health requests", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce(makeJussiProbe());
    getServerData = makeGetServerData(counters, {
      headers: { [SERVER]: { "X-Edge-Key": "test-key" } },
    });

    await getServerData(SERVER);

    expect(fetchWithTimeout).toHaveBeenCalledTimes(2);
    for (const [server, options] of fetchWithTimeout.mock.calls) {
      expect(server).toBe(SERVER);
      expect(options.headers).toMatchObject({
        "Content-Type": "application/json",
        "User-Agent": "jest-agent",
        "X-Edge-Key": "test-key",
      });
    }
  });

  test("increments notChosen and throws when version response is not ok", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce({
        response: { ok: false, status: 503 },
        latency: 5,
      })
      .mockResolvedValueOnce(makeJussiProbe());

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments notChosen and throws when jussi response is not ok", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce({
        response: { ok: false, status: 503 },
        latency: 5,
      });

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments notChosen and throws on empty version response", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce({ response: { ok: true }, data: "{}", latency: 5 })
      .mockResolvedValueOnce(makeJussiProbe());

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments notChosen and throws when blockchain version is too low", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe("0.22.0"))
      .mockResolvedValueOnce(makeJussiProbe());

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments notChosen and throws on empty jussi response", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce({
        response: { ok: true },
        data: "null",
        latency: 5,
      });

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments notChosen and throws when jussi status is not OK", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce({
        response: { ok: true },
        data: JSON.stringify({ status: "ERROR", jussi_num: 1000200 }),
        latency: 5,
      });

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("increments jussiBehind and throws when jussi_number is 20000000", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce(makeJussiProbe(20000000));

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementJussiBehind).toHaveBeenCalledWith(SERVER);
    expect(counters.incrementNotChosen).not.toHaveBeenCalled();
  });

  test("increments jussiBehind and throws when node is too far behind", async () => {
    // Set maxJussi to a high value so the node appears behind
    await counters.updateMaxJussi(1001000);
    // jussi_number is more than MAX_JUSSI_DIFF behind maxJussi
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce(makeJussiProbe(1000000 - MAX_JUSSI_DIFF - 1));

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementJussiBehind).toHaveBeenCalledWith(SERVER);
  });

  test("increments timedOut when fetchWithTimeout throws a timeout error (message includes 'timed out')", async () => {
    const timeoutErr = new Error(
      `Fetch request to ${SERVER} timed out after ${TIMEOUT} ms`,
    );
    fetchWithTimeout.mockRejectedValue(timeoutErr);

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementTimedOut).toHaveBeenCalledWith(SERVER);
  });

  test("increments timedOut when fetchWithTimeout throws an AbortError", async () => {
    const abortErr = new Error("The operation was aborted");
    abortErr.name = "AbortError";
    fetchWithTimeout.mockRejectedValue(abortErr);

    await expect(getServerData(SERVER)).rejects.toThrow();
    expect(counters.incrementTimedOut).toHaveBeenCalledWith(SERVER);
  });

  test("does not increment timedOut for generic network errors", async () => {
    fetchWithTimeout.mockRejectedValue(new Error("Network failure"));

    await expect(getServerData(SERVER)).rejects.toThrow("Network failure");
    expect(counters.incrementTimedOut).not.toHaveBeenCalled();
  });

  test("labels GET probe failures as jussi failures", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockRejectedValueOnce(new Error("GET failed"));

    await expect(getServerData(SERVER)).rejects.toThrow(
      "(jussi_number) request failed: GET failed",
    );
  });

  test("rejects a jussi response without a numeric jussi_num", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce({
        response: { ok: true },
        data: JSON.stringify({ status: "OK" }),
        latency: 5,
      });

    await expect(getServerData(SERVER)).rejects.toThrow("Invalid jussi_number");
    // A missing value must not poison the shared maximum with NaN.
    expect(counters.maxJussi).toBe(-1);
    expect(counters.incrementNotChosen).toHaveBeenCalledWith(SERVER);
  });

  test("accepts a numeric string jussi_num", async () => {
    fetchWithTimeout
      .mockResolvedValueOnce(makeVersionProbe())
      .mockResolvedValueOnce({
        response: { ok: true },
        data: JSON.stringify({ status: "OK", jussi_num: "1000200" }),
        latency: 5,
      });

    await expect(getServerData(SERVER)).resolves.toMatchObject({
      jussi_number: 1000200,
    });
  });

  test("cancels and settles the sibling probe before rejecting", async () => {
    let siblingAborted = false;
    fetchWithTimeout.mockImplementation((server, { method, signal }) =>
      method === "POST"
        ? Promise.reject(new Error("POST failed"))
        : new Promise((resolve, reject) => {
            signal.addEventListener("abort", () => {
              siblingAborted = true;
              reject(new Error("cancelled"));
            });
          }),
    );

    await expect(getServerData(SERVER)).rejects.toThrow("POST failed");
    expect(siblingAborted).toBe(true);
    expect(counters.incrementTimedOut).not.toHaveBeenCalled();
  });
});

describe("createHealthMonitor", () => {
  const monitors = [];
  const nodeData = (server) => ({
    server,
    version: { result: { blockchain_version: "0.23.0" } },
    jussi_number: 100,
  });

  function makeMonitor(overrides = {}) {
    const monitor = createHealthMonitor({
      nodes: ["a", "b"],
      getServerData: async (server) => nodeData(server),
      createLimit: async () => (fn) => fn(),
      circuitBreaker: new CircuitBreaker(),
      logger: () => {},
      ...overrides,
    });
    monitors.push(monitor);
    return monitor;
  }

  afterEach(async () => {
    await Promise.all(monitors.splice(0).map((monitor) => monitor.stop()));
    jest.useRealTimers();
  });

  test("single-flights concurrent refreshes and reuses one limiter", async () => {
    const gate = Promise.withResolvers();
    const probesStarted = Promise.withResolvers();
    const getServerData = jest.fn(async (server) => {
      if (getServerData.mock.calls.length === 2) {
        probesStarted.resolve();
      }
      await gate.promise;
      return nodeData(server);
    });
    const createLimit = jest.fn(async () => (fn) => fn());
    const monitor = makeMonitor({ getServerData, createLimit });
    const first = monitor.refresh();
    const second = monitor.refresh();

    expect(second).toBe(first);
    await probesStarted.promise;
    expect(getServerData).toHaveBeenCalledTimes(2);
    gate.resolve();
    await first;
    await monitor.refresh();

    expect(createLimit).toHaveBeenCalledTimes(1);
    expect(getServerData).toHaveBeenCalledTimes(4);
    expect(monitor.getHealthyNodes().map((node) => node.server)).toEqual([
      "a",
      "b",
    ]);
  });

  test("schedules the next cycle only after all probes settle", async () => {
    jest.useFakeTimers();
    const gate = Promise.withResolvers();
    const probesStarted = Promise.withResolvers();
    const getServerData = jest.fn(async (server) => {
      if (getServerData.mock.calls.length === 2) {
        probesStarted.resolve();
      }
      await gate.promise;
      return nodeData(server);
    });
    const monitor = makeMonitor({ getServerData, intervalMs: 5000 });
    const initial = monitor.start();

    await probesStarted.promise;
    await jest.advanceTimersByTimeAsync(20000);
    expect(getServerData).toHaveBeenCalledTimes(2);
    gate.resolve();
    await initial;
    await jest.advanceTimersByTimeAsync(4999);
    expect(getServerData).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(getServerData).toHaveBeenCalledTimes(4);
  });

  test("records failed probes and recovers an entirely unavailable fleet", async () => {
    let now = 0;
    const circuitBreaker = new CircuitBreaker({
      enabled: true,
      failureThreshold: 1,
      cooldownMs: 1000,
      now: () => now,
    });
    const getServerData = jest.fn(async (server) => nodeData(server));
    const monitor = makeMonitor({ circuitBreaker, getServerData });

    await monitor.refresh();
    getServerData.mockRejectedValue(new Error("offline"));
    await monitor.refresh();
    expect(monitor.getHealthyNodes()).toEqual([]);
    expect(circuitBreaker.getState().a).toEqual({ failures: 1, open: true });

    now = 1000;
    getServerData.mockImplementation(async (server) => nodeData(server));
    await monitor.refresh();
    expect(monitor.getHealthyNodes()).toHaveLength(2);
    expect(circuitBreaker.getState().a).toEqual({ failures: 0, open: false });
  });

  test("preserves fresh probe results for breaker-skipped nodes", async () => {
    const circuitBreaker = new CircuitBreaker({
      enabled: true,
      failureThreshold: 1,
      cooldownMs: 1000,
      now: () => 0,
    });
    const getServerData = jest.fn(async (server) => nodeData(server));
    const monitor = makeMonitor({ circuitBreaker, getServerData });

    await monitor.refresh();
    circuitBreaker.recordFailure("a");
    getServerData.mockImplementation(async (server) => {
      if (server === "b") {
        throw new Error("offline");
      }
      return nodeData(server);
    });
    await monitor.refresh();

    expect(getServerData.mock.calls.map(([server]) => server)).toEqual([
      "a",
      "b",
      "b",
    ]);
    expect(monitor.getHealthyNodes().map((node) => node.server)).toEqual(["a"]);
  });

  test("does not route from expired snapshots", async () => {
    let now = 0;
    const monitor = makeMonitor({ now: () => now, maxAgeMs: 100 });
    await monitor.refresh();
    expect(monitor.getHealthyNodes()).toHaveLength(2);
    now = 100;
    expect(monitor.getHealthyNodes()).toEqual([]);
  });

  test("shutdown aborts active probes without recording upstream failures", async () => {
    const started = Promise.withResolvers();
    const circuitBreaker = new CircuitBreaker({ enabled: true });
    const getServerData = jest.fn(
      (server, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new Error("cancelled")),
          );
          if (getServerData.mock.calls.length === 2) {
            started.resolve();
          }
        }),
    );
    const monitor = makeMonitor({ getServerData, circuitBreaker });
    const refresh = monitor.refresh();
    await started.promise;
    await monitor.stop();
    await refresh;
    expect(monitor.getHealthyNodes()).toEqual([]);
    expect(circuitBreaker.getState()).toEqual({});
  });
});
