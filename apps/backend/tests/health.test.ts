import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createApp } from "../src/app.js";

const server = createServer(createApp(null));
let baseUrl: string;

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(() => server[Symbol.asyncDispose]());

test("GET /api/v1/health returns 200 and the service status", async () => {
  const response = await fetch(`${baseUrl}/api/v1/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    service: "infrapilot-api",
  });
});

test("health response hides the framework and disables MIME sniffing", async () => {
  const response = await fetch(`${baseUrl}/api/v1/health`);
  await response.body?.cancel();
  assert.equal(response.headers.has("x-powered-by"), false);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("unknown routes return 404 without a stack trace", async () => {
  const response = await fetch(`${baseUrl}/api/v1/unknown`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Route not found" });
});

function postJson(body: string) {
  return fetch(`${baseUrl}/api/v1/health`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
}

test("malformed JSON returns 400 without a stack trace", async () => {
  const response = await postJson('{"value":');
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Bad request" });
});

test("JSON over 100 KiB returns 413 without a stack trace", async () => {
  const response = await postJson(JSON.stringify({ value: "a".repeat(100 * 1024) }));
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: "Request body too large" });
});
