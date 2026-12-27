// What asking for JSON gives: the JSON, an error with its status and the wait it asks for, or one whose code
// says that the connection broke. A real server on this computer answers, in place of the provider's.
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { test } from "node:test";
import { httpGetJson, retryAfterMs } from "../out/usage/service/httpClient.js";

/** Asks a server that answers with `respond`. */
async function ask(t, respond, timeoutMs) {
  // The server speaks plain HTTP, and only the client has a certificate to check.
  t.mock.method(https, "get", (url, options, onResponse) => http.get(url, options, onResponse));
  const server = http.createServer((request, response) => respond(response, request));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => (server.closeAllConnections(), server.close()));
  return httpGetJson({ url: `http://127.0.0.1:${server.address().port}/usage`, headers: { "x-test": "yes" }, timeoutMs });
}
const json = (value) => (response) => response.end(JSON.stringify(value));

test("an answer comes as it was sent, also with a character that arrives in two pieces", async (t) => {
  assert.deepEqual(await ask(t, (response, request) => json({ asked: request.headers["x-test"] })(response)), { asked: "yes" });
  const bytes = Buffer.from(JSON.stringify({ plan: "Größe" }));
  const middle = bytes.indexOf(0xc3) + 1;
  const inTwo = (response) => (response.write(bytes.subarray(0, middle)), setTimeout(() => response.end(bytes.subarray(middle)), 30));
  assert.deepEqual(await ask(t, inTwo), { plan: "Größe" });
});

test("an error has its status, its words and how long to wait", async (t) => {
  const busy = (response) => (response.writeHead(429, { "retry-after": "90" }), response.end("slow down"));
  await assert.rejects(ask(t, busy), { name: "HttpError", statusCode: 429, body: "slow down", retryAfterMs: 90_000 });
  await assert.rejects(ask(t, (response) => response.end("<html>")), /Invalid JSON/);
});

for (const [name, respond, ...codes] of [
  ["breaks off halfway", (response) => (response.write('{"a":'), setTimeout(() => response.destroy(), 30)), "ECONNRESET"],
  ["is cut before it starts", (response) => response.socket.destroy(), "ECONNRESET"],
  ["never comes", () => {}, "ETIMEDOUT"],
  // Which of the two depends on the version of Node.
  ["stops halfway", (response) => response.write('{"a":'), "ETIMEDOUT", "ECONNRESET"],
]) {
  test(`one that ${name} fails with a code`, (t) => assert.rejects(ask(t, respond, 200), (error) => codes.includes(error.code)));
}

test("the wait is in seconds or a date, and never none", () => {
  const inAMinute = retryAfterMs(new Date(Date.now() + 60_000).toUTCString());
  assert.ok(inAMinute > 57_000 && inAMinute <= 60_000, String(inAMinute));
  assert.deepEqual(["5", "0", "-3", "soon", "", undefined].map(retryAfterMs), [5_000, 1_000, 1_000, undefined, undefined, undefined]);
});
