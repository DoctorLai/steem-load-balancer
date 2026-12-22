import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

describe("container health probe over HTTPS", () => {
  let dir;
  let cert;
  let server;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "healthcheck-"));
    cert = path.join(dir, "cert.pem");
    const key = path.join(dir, "key.pem");
    const args =
      "req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=rpc.example.com " +
      "-addext subjectAltName=DNS:rpc.example.com";
    execFileSync(
      "openssl",
      [...args.split(" "), "-keyout", key, "-out", cert],
      { stdio: "pipe" },
    );
    server = https.createServer(
      { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
      (req, res) => res.end("OK"),
    );
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function probeExitCode(env) {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        ["tools/healthcheck.js"],
        {
          env: {
            ...process.env,
            HEALTHCHECK_PORT: String(server.address().port),
            ...env,
          },
        },
        (error) => resolve(error ? error.code : 0),
      );
    });
  }

  test("accepts a trusted certificate for a public hostname", async () => {
    expect(await probeExitCode({ NODE_EXTRA_CA_CERTS: cert })).toBe(0);
  });

  test("rejects an untrusted certificate", async () => {
    expect(await probeExitCode({})).toBe(1);
  });
});
