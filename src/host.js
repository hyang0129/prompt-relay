import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  unlinkSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { origin, policy, snapshot, validatePatch, draft } from "./git.js";

export const project = fileURLToPath(new URL("../", import.meta.url));
export const home = resolve(
  process.env.PROMPT_RELAY_HOME || join(homedir(), ".config", "prompt-relay"),
);
export const hash = (data) => createHash("sha256").update(data).digest("hex");
const rand = (n) => randomBytes(n).toString("hex");
const config = join(home, "config.json");
const helper = readFileSync(join(project, "src/task.mjs.txt"));
const check = (condition, message) => {
  if (!condition) throw Error(message);
};
const load = (file) => JSON.parse(readFileSync(file, "utf8"));

function save(file, obj) {
  const tmp = file + "." + rand(8);
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
  renameSync(tmp, file);
}

export function readConfig() {
  check(
    existsSync(config),
    "No relay configured. Run npm run setup on your trusted host.",
  );
  const cfg = load(config);
  check(
    /^(https:\/\/[a-z0-9.-]+|http:\/\/127\.0\.0\.1:\d+)$/.test(cfg.url) &&
      /^[a-f0-9]{64}$/.test(cfg.key),
    "Invalid relay configuration.",
  );
  return cfg;
}
function jobPath(id) {
  check(/^[a-f0-9]{32}$/.test(id), "Expected a 32-character job ID.");
  return join(home, id + ".json");
}
async function request(cfg, path, method = "GET", headers = {}, body) {
  const res = await fetch(cfg.url + "/v1/" + path, {
    method,
    headers: { ...headers, Authorization: "Bearer " + cfg.key },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(120000),
  });
  check(
    res.ok,
    "Relay HTTP " +
      res.status +
      " for " +
      path +
      (res.status === 410 ? " (missing, expired or canceled)" : ""),
  );
  return res;
}
async function health(cfg) {
  const info = await (await request(cfg, "health")).json();
  check(
    info.protocol === 1 && info.helper === hash(helper),
    "Helper mismatch. Use the checkout matching the deployed version or update the primary installation.",
  );
  return info;
}
export async function doctor() {
  const cfg = readConfig();
  const { owner } = await health(cfg);
  const tools = ["git", "gh"].map(
    (tool) =>
      tool +
      ": " +
      (spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0
        ? "installed"
        : "missing"),
  );
  check(tools[0].endsWith("installed"), "Install Git.");
  return (
    "Relay ready at " +
    cfg.url +
    " (" +
    (owner ?? "primary") +
    ")\n" +
    tools.join(", ") +
    ". GitHub CLI is optional for patch-only work."
  );
}
const hosted =
  /^https:\/\/(prompt-relay-[0-9a-f]{12})\.[a-z0-9-]+\.workers\.dev$/;
const labelPattern = /^[a-z][a-z0-9-]{0,30}$/;

export function enroll(url) {
  check(hosted.test(url), "Use the exact HTTPS workers.dev relay origin.");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  check(
    !existsSync(join(home, "pending.json")),
    "Finish the pending setup first.",
  );
  if (!existsSync(config)) {
    writeFileSync(
      config,
      JSON.stringify({ url, key: rand(32), peer: true }) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  }
  const current = readConfig();
  check(
    current.peer && current.url === url,
    "Existing host configuration differs. Use a new PROMPT_RELAY_HOME.",
  );
  return hash(current.key);
}

function peerConfig(opts, current) {
  check(!(opts.pair && opts.unpair), "Choose --pair or --unpair.");
  const peers = new Map(Object.entries(current?.peers ?? {}));
  if (opts.pair || opts.unpair) {
    check(current && !current.peer, "Pair hosts on the primary installation.");
    const [name, digest, ...rest] = (opts.pair || opts.unpair).split("=");
    check(
      labelPattern.test(name) && name !== "primary" && !rest.length,
      "Invalid peer label.",
    );
    if (opts.pair) {
      check(
        /^[a-f0-9]{64}$/.test(digest) && digest !== hash(current.key),
        "Use --pair name=SHA256 from the peer enrollment command.",
      );
      peers.set(name, digest);
    } else {
      check(digest === undefined && peers.has(name), "Unknown peer.");
      peers.delete(name);
    }
  }
  check(
    peers.size <= 16 && new Set(peers.values()).size === peers.size,
    "Use at most 16 distinct peers.",
  );
  return Object.fromEntries(peers);
}

export async function setup(opts) {
  check(!opts.update || !opts.replace, "Choose --update or --replace.");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const current = existsSync(config) ? readConfig() : null;
  if (current && !opts.update && !opts.replace && !opts.pair && !opts.unpair)
    return doctor();
  check(!current?.peer, "Manage deployments on the primary host.");
  const peers = peerConfig(opts, current);
  const peerList =
    Object.entries(peers)
      .map(([label, digest]) => label + "=" + digest)
      .join(",") || "none";

  check(!opts.update || current, "No configuration to update.");
  check(
    !opts.replace || !current,
    "Use a fresh PROMPT_RELAY_HOME to replace a machine.",
  );
  const expected = opts.replace || current?.url;
  const match = hosted.exec(expected);
  if (expected)
    check(
      match,
      "Use the exact workers.dev origin of an existing Prompt Relay instance.",
    );
  const name = match?.[1] || "prompt-relay-" + rand(6);
  const pending = join(home, "pending.json");
  const record = existsSync(pending)
    ? load(pending)
    : {
        name,
        key: current?.key || rand(32),
        expected: expected || null,
        peerList,
      };
  check(
    record.expected === (expected || null) &&
      (record.peerList ?? "none") === peerList,
    "Finish the interrupted setup first. See README recovery instructions.",
  );
  save(pending, record);
  console.error(
    "Deploying " + record.name + " with the current Wrangler account...",
  );
  const result = spawnSync(
    join(project, "node_modules/.bin/wrangler"),
    [
      "deploy",
      "--name",
      record.name,
      "--no-autoconfig",
      "--var",
      "ADMIN_SHA256:" + hash(record.key),
      "--var",
      "RELAY_PEERS:" + peerList,
    ],
    {
      encoding: "utf8",
      cwd: project,
      stdio: ["inherit", "pipe", "inherit"],
      env: { ...process.env, NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" },
    },
  );
  if (result.status !== 0) {
    console.error(result.stdout || "");
    throw Error(
      "Deployment failed. Check npx wrangler whoami, then retry setup.",
    );
  }
  const url = result.stdout.match(
    new RegExp("https://" + record.name + "\\.[a-z0-9-]+\\.workers\\.dev\\b"),
  )?.[0];
  check(
    url && (!expected || expected === url),
    "Expected workers.dev URL missing or mismatched. Check the selected account before retrying.",
  );
  const cfg = { url, key: record.key, peers };
  for (let i = 0; ; i++) {
    try {
      await health(cfg);
      break;
    } catch (error) {
      if (i >= 6) throw error;
      await wait(1500);
    }
  }
  save(config, cfg);
  unlinkSync(pending);
  return doctor();
}

export function prompt(job, ticket) {
  const base = job.url + "/v1/jobs/" + job.id;
  const helperUrl = job.url + "/v1/task.mjs";
  const local = job.url.startsWith("http://127.0.0.1:");
  const protocol = local ? "http" : "https";
  return [
    "Work in a fresh task directory using only shell tools, Git, curl and Node 24.14+. Respect network policy. No plugins, saved accounts or browser login. Do not print or forward the ticket, keys or headers. Do not use credentials from the checkout.",
    "Task: " + job.task,
    "Allowed changes: " +
      JSON.stringify(job.allow) +
      ". A trailing slash allows that directory. Work only inside checkout/.",
    "Checks: " + job.checks,
    "Source base: " + job.base + ". The snapshot has one synthetic commit.",
    "Run this block once, without tracing, in a NEW empty directory. Stop if any step fails. Do not paste the ticket into the reply.",
    "~~~sh",
    "set -eu",
    "umask 077",
    "curl -qfsS --proto =" +
      protocol +
      " --max-time 60 " +
      helperUrl +
      " -o task.mjs",
    "node -e \"const fs=require('node:fs'); process.exit(require('node:crypto').createHash('sha256').update(fs.readFileSync('task.mjs')).digest('hex')==='" +
      hash(helper) +
      "'?0:1)\"",
    "node --use-env-proxy task.mjs claim " +
      base +
      " " +
      job.digest +
      " <<'TICKET'",
    ticket,
    "TICKET",
    "~~~",
    "Complete the task and checks. Never deploy or push. Stage only the intended changes including new files. Review the staged diff. From checkout/ run node --use-env-proxy ../task.mjs submit once. Report the receipt and checks. If there is no change, run node ../task.mjs forget and report why. If transport fails, retain the patch locally. The ticket expires after five minutes and the return window is two hours from claim.",
  ].join("\n");
}

export async function issue(opts, beforeUpload) {
  const cfg = readConfig();
  check(
    opts.task?.trim() && opts.task.length < 12000,
    "Supply a task using --task or --task-file.",
  );
  check(
    !opts.module || opts.preview,
    "--module requires a dedicated --preview Worker.",
  );
  const allow = policy(opts.allow);
  const { repo, base, tree, bytes } = snapshot(opts.repo || ".", opts.ref);
  check(
    !home.startsWith(repo + "/") && home !== repo,
    "Keep relay state outside the source repository.",
  );
  const target = opts.pr ? origin(repo) : undefined;
  if (opts.preview) {
    check(
      /^prompt-relay-preview-[a-z0-9-]{1,40}$/.test(opts.preview),
      "Specify a dedicated prompt-relay-preview-* Worker.",
    );
    check(
      opts.module && allow.includes(opts.module) && /\.m?js$/.test(opts.module),
      "--module must name a specific allowed JS file.",
    );
  }
  // Freeze the selected commit and check local policy before starting a VM.
  // Only create the ticket and upload the bundle once the VM is ready.
  await beforeUpload?.();
  const id = rand(16),
    ticket = rand(32);
  const job = {
    url: cfg.url,
    id,
    repo,
    base,
    tree,
    allow,
    target,
    preview: opts.preview,
    module: opts.module,
    task: opts.task,
    checks: opts.checks || "Run relevant project tests.",
    digest: hash(bytes),
  };
  await health(cfg);
  const result = await (
    await request(
      cfg,
      "jobs/" + id,
      "POST",
      { "X-Ticket-SHA256": hash(ticket) },
      bytes,
    )
  ).json();
  save(jobPath(id), job);
  console.error(
    "Job " +
      id +
      " | " +
      bytes.length +
      " bytes | claim before " +
      new Date(result.until).toISOString(),
  );
  return { id, instructions: prompt(job, ticket) };
}

function jobFor(id) {
  const cfg = readConfig();
  const job = load(jobPath(id));
  check(job.url === cfg.url && job.id === id, "Wrong relay or job.");
  return { cfg, job };
}

export async function inspect(id, action) {
  const { cfg } = jobFor(id);
  return JSON.stringify(
    await (
      await request(cfg, "jobs/" + id, action === "cancel" ? "DELETE" : "GET")
    ).json(),
  );
}

export async function collect(id, opts = {}) {
  const { cfg, job } = jobFor(id);
  let state;
  do {
    state = await (await request(cfg, "jobs/" + id)).json();
    if (state.state === "submitted") break;
    check(
      opts.wait,
      "Job is " + state.state + ". Use collect " + id + " --wait.",
    );
    await wait(5000);
  } while (true);
  const patch = Buffer.from(
    await (await request(cfg, "jobs/" + id + "/result")).arrayBuffer(),
  );
  check(hash(patch) === state.receipt, "Receipt mismatch.");
  if (opts.repo) job.repo = resolve(opts.repo);
  if (job.target)
    check(job.target === origin(job.repo), "Wrong GitHub repository.");
  const { tree, names } = validatePatch(job, patch);
  const out = join(home, id + ".patch");
  writeFileSync(out, patch, { mode: 0o600 });
  save(jobPath(id), { ...job, receipt: state.receipt, resultTree: tree });
  return JSON.stringify(
    { job: id, files: names, patch: out, sha256: state.receipt },
    null,
    2,
  );
}

export async function preview(job, tree, send = fetch) {
  check(
    job.preview &&
      job.module &&
      /^prompt-relay-preview-[a-z0-9-]{1,40}$/.test(job.preview),
    "No staging target assigned.",
  );
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } =
    process.env;
  check(
    token && /^[0-9a-f]{32}$/.test(account),
    "Supply the staging-only CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID on the trusted host.",
  );
  const source = execFileSync(
    "git",
    ["--no-replace-objects", "cat-file", "blob", tree + ":" + job.module],
    {
      cwd: job.repo,
      maxBuffer: 5 * 1024 ** 2,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      main_module: "worker.mjs",
      compatibility_date: "2026-12-18",
      bindings: [],
    }),
  );
  form.set(
    "worker.mjs",
    new Blob([source], { type: "application/javascript+module" }),
    "worker.mjs",
  );
  const res = await send(
    "https://api.cloudflare.com/client/v4/accounts/" +
      account +
      "/workers/scripts/" +
      job.preview,
    {
      method: "PUT",
      headers: { Authorization: "Bearer " + token },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    },
  );
  check(
    res.ok && (await res.json()).success,
    "Staging upload rejected (HTTP " + res.status + ").",
  );
  return "Updated staging Worker " + job.preview;
}

export async function publish(action, id, receipt) {
  const { cfg, job } = jobFor(id);
  check(
    job.receipt && receipt === job.receipt,
    "Supply --sha with the full reviewed receipt from collect.",
  );
  if (job[action + "Result"]) return job[action + "Result"];
  const data = readFileSync(join(home, id + ".patch"));
  check(hash(data) === receipt, "Local patch changed.");
  const { tree } = validatePatch(job, data);
  check(tree === job.resultTree, "Local result differs from reviewed tree.");
  const state = await (await request(cfg, "jobs/" + id)).json();
  check(
    state.state === "submitted" && state.receipt === receipt,
    "Job expired, changed or canceled.",
  );
  const answer = action === "pr" ? draft(job, tree) : await preview(job, tree);
  save(jobPath(id), { ...job, [action + "Result"]: answer });
  return answer;
}
