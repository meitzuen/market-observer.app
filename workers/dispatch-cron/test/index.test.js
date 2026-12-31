// Run: npm test (from workers/dispatch-cron)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { CHIPS_CRONS, buildDispatchRequest, dispatch } from "../src/index.js";

const env = {
  GITHUB_TOKEN: "t0ken",
  GITHUB_REPO: "meitzuen/market-observer.app",
  GITHUB_WORKFLOW: "update_data.yml",
  GITHUB_REF: "main",
};

test("builds the workflow_dispatch request", async () => {
  const req = buildDispatchRequest(env);
  assert.equal(req.method, "POST");
  assert.equal(
    req.url,
    "https://api.github.com/repos/meitzuen/market-observer.app/actions/workflows/update_data.yml/dispatches",
  );
  assert.equal(req.headers.get("Authorization"), "Bearer t0ken");
  assert.ok(req.headers.get("User-Agent"));
  assert.deepEqual(await req.json(), { ref: "main", inputs: { skip_if_done: "true" } });
});

test("chips crons start market_chips.yml, and wrangler.jsonc has them all", async () => {
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const crons = JSON.parse(config.match(/"crons":\s*(\[[^\]]*\])/)[1]);
  assert.equal(crons.length, 4);
  for (const cron of CHIPS_CRONS) {
    assert.ok(crons.includes(cron), cron);
    const req = buildDispatchRequest(env, cron);
    assert.match(req.url, /\/market_chips\.yml\/dispatches$/);
    assert.deepEqual(await req.json(), { ref: "main", inputs: {} });
  }
  assert.match(buildDispatchRequest(env, "30 7 * * 1-5").url, /\/update_data\.yml\//);
});

test("refuses to run without a token or with a bad repo", () => {
  assert.throws(() => buildDispatchRequest({ ...env, GITHUB_TOKEN: "" }), /GITHUB_TOKEN/);
  assert.throws(() => buildDispatchRequest({ ...env, GITHUB_REPO: "x/y/z" }), /GITHUB_REPO/);
});

test("throws on a non-2xx answer so the cron shows as failed", async () => {
  const fake = async () => new Response('{"message":"Bad credentials"}', { status: 401 });
  await assert.rejects(dispatch(env, "30 7 * * 1-5", fake), /401 .*Bad credentials/);
});

test("scheduled() dispatches once", async () => {
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (req) => {
    calls.push(req.url);
    return new Response(null, { status: 204 });
  };
  try {
    await worker.scheduled({ cron: "30 7 * * 1-5" }, env, {});
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(calls.length, 1);
});
