// Cloudflare Worker: on a Cron Trigger, start a GitHub Actions workflow through
// the workflow_dispatch API: "Market Chips and Stock Events" for the crons in
// CHIPS_CRONS, "Update Stock Data" for the others.
//
// Update Stock Data skips when R2 already has the day's data
// (skip_if_done), so firing more than once a day is safe and is how a late
// index gets retried. Market Chips only fills in what is missing, so running it
// again (e.g. by GitHub's own late schedule) is safe too.
//
// Secrets / vars (see wrangler.jsonc and README.md):
//   GITHUB_TOKEN     secret, fine-grained PAT with "Actions: Read and write" on the repo
//   GITHUB_REPO      "owner/name"
//   GITHUB_WORKFLOW  workflow file of the other crons, e.g. "update_data.yml"
//   GITHUB_REF       branch to run on, e.g. "main"

// Must match the strings in wrangler.jsonc (tested).
export const CHIPS_CRONS = ["45 14 * * *", "30 23 * * *"];

export function workflowFor(env, cron) {
  if (CHIPS_CRONS.includes(cron)) return { file: "market_chips.yml", inputs: {} };
  // workflow_dispatch inputs are always strings on the wire.
  return { file: env.GITHUB_WORKFLOW || "update_data.yml", inputs: { skip_if_done: "true" } };
}

export function buildDispatchRequest(env, cron) {
  const repo = env.GITHUB_REPO;
  const { file, inputs } = workflowFor(env, cron);
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN secret is not set");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) {
    throw new Error(`GITHUB_REPO must be "owner/name", got "${repo}"`);
  }
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(file)}/dispatches`;
  return new Request(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "observe-market-dispatch-cron",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ref: env.GITHUB_REF || "main", inputs }),
  });
}

export async function dispatch(env, cron, fetchImpl = fetch) {
  const res = await fetchImpl(buildDispatchRequest(env, cron));
  if (!res.ok) {
    const text = await res.text();
    // Throwing marks the cron invocation as failed in the Worker's logs.
    throw new Error(`workflow_dispatch failed: ${res.status} ${text.slice(0, 500)}`);
  }
  return res.status;
}

export default {
  async scheduled(controller, env, ctx) {
    const status = await dispatch(env, controller.cron);
    console.log(`cron "${controller.cron}" dispatched ${workflowFor(env, controller.cron).file} on ${env.GITHUB_REF}: HTTP ${status}`);
  },

  // No public HTTP surface: workers_dev and routes are off in wrangler.jsonc.
  // This only answers `wrangler dev` so a local run shows something.
  async fetch() {
    return new Response("dispatch-cron: cron-only Worker\n", { status: 404 });
  },
};
