import { fetchWithTimeout } from "../src/network.js";
import fetch from "node-fetch";
import http from "node:http";
jest.mock("node-fetch", () => jest.fn());

describe("fetchWithTimeout", () => {
  const TEST_URL = "https://jsonplaceholder.typicode.com/todos/1";

  beforeEach(() => {
    fetch.mockReset();
  });

  it("should return response and latency for a successful fetch", async () => {
    const mockResponse = { ok: true, text: async () => '{"id":1}' };
    fetch.mockResolvedValue(mockResponse);

    const { response, data, latency } = await fetchWithTimeout(
      TEST_URL,
      {},
      5000,
    );

    expect(response.ok).toBe(true);
    expect(JSON.parse(data)).toHaveProperty("id", 1);
    expect(typeof latency).toBe("number");
    expect(latency).toBeGreaterThanOrEqual(0);
    expect(latency).toBeLessThan(5000);
  });

  it("uses default options and timeout when they are omitted", async () => {
    const mockResponse = { ok: true, text: async () => "" };
    fetch.mockResolvedValue(mockResponse);

    await expect(fetchWithTimeout(TEST_URL)).resolves.toMatchObject({
      response: mockResponse,
    });
    expect(fetch).toHaveBeenCalledWith(
      TEST_URL,
      expect.objectContaining({ signal: expect.any(Object) }),
    );
  });

  it("should throw an error if fetch times out", async () => {
    // Mock fetch to never resolve, but listen to abort signal
    fetch.mockImplementation((url, options) => {
      const { signal } = options || {};
      return new Promise((resolve, reject) => {
        if (signal) {
          signal.addEventListener("abort", () => {
            const err = new Error("The operation was aborted");
            err.name = "AbortError";
            reject(err);
          });
        }
        // never resolves
      });
    });

    const timeout = 100;
    await expect(fetchWithTimeout(TEST_URL, {}, timeout)).rejects.toThrow(
      `Fetch request to ${TEST_URL} timed out after ${timeout} ms`,
    );
  });

  it("should throw network errors correctly", async () => {
    fetch.mockRejectedValue(new Error("Network failure"));

    await expect(fetchWithTimeout(TEST_URL, {}, 5000)).rejects.toThrow(
      "Network failure",
    );
  });

  it("keeps the timeout active while consuming a stalled response body", async () => {
    fetch.mockImplementation(async (url, { signal }) => ({
      ok: true,
      text: () =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            const error = new Error("The operation was aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    }));

    await expect(fetchWithTimeout(TEST_URL, {}, 30)).rejects.toThrow(
      `Fetch request to ${TEST_URL} timed out after 30 ms`,
    );
  });

  it("aborts a stalled body on a real HTTP connection", async () => {
    const actualFetch = jest.requireActual("node-fetch");
    fetch.mockImplementation(actualFetch.default ?? actualFetch);
    let receivedRequest = false;
    const server = http.createServer((req, res) => {
      receivedRequest = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write('{"partial":');
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;

    try {
      await expect(fetchWithTimeout(url, {}, 150)).rejects.toThrow(
        `Fetch request to ${url} timed out after 150 ms`,
      );
      expect(receivedRequest).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("preserves caller cancellation instead of reporting a timeout", async () => {
    fetch.mockImplementation(
      (url, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            const error = new Error("cancelled by caller");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    const controller = new AbortController();
    const pending = fetchWithTimeout(
      TEST_URL,
      { signal: controller.signal },
      5000,
    );
    controller.abort();

    await expect(pending).rejects.toMatchObject({
      name: "AbortError",
      message: "cancelled by caller",
    });
  });

  it("should measure latency roughly correctly", async () => {
    const mockResponse = { ok: true, text: async () => '{"id":1}' };
    fetch.mockImplementation(async () => {
      // simulate 50ms latency
      await new Promise((res) => setTimeout(res, 50));
      return mockResponse;
    });

    const { latency } = await fetchWithTimeout(TEST_URL, {}, 5000);
    expect(Math.ceil(latency)).toBeGreaterThanOrEqual(50);
    expect(latency).toBeLessThan(5000);
  });
});
