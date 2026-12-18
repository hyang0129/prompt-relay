import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import { hash, inspect, issue } from "./host.js";
import {
  checkTools,
  cloudRequirement,
  verifySettings,
} from "./cloud-status.js";

function environment(profile) {
  const env = { CODEX_HOME: profile };
  for (const name of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "SHELL",
    "TMPDIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
    "NODE_EXTRA_CA_CERTS",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function requirement() {
  return cloudRequirement(
    process.env.PROMPT_RELAY_MODEL,
    process.env.PROMPT_RELAY_EFFORT,
  );
}

export function cloudDoctor(command, profile) {
  const target = requirement();
  if (!target) return "Cloud uses account defaults (unverified).";
  if (!command || !profile)
    throw Error("Configure the Cloud CLI and profile for model verification.");
  checkTools(command, { env: environment(profile) });
  return `Cloud requires ${target.model} (${target.effort}). Each job checks Cloud settings and write access before upload.`;
}

// Stream the private prompt on stdin. Raw CLI events can contain the full bootstrap.
export async function runCloud(
  instructions,
  command,
  profile,
  { target, thread, digest } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), "relay-cloud-"));
  try {
    const env = environment(profile);
    const probe = digest !== undefined;
    if (target && !probe && !thread)
      throw Error("Missing verified Cloud session.");
    if (probe) checkTools(command, { cwd, env });
    const child = spawn(
      command,
      [
        "exec",
        ...(thread ? ["resume", thread] : []),
        "--cloud",
        "--json",
        "--skip-git-repo-check",
        ...(target ? ["--effort", target.effort] : []),
        "-",
      ],
      {
        cwd,
        env,
        stdio: ["pipe", "pipe", "ignore"],
        timeout: probe ? 180000 : 0,
      },
    );
    const exited = new Promise((resolve) => {
      child.once("error", () => resolve(-1));
      child.once("close", (code) => resolve(code));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(instructions + "\n");
    let last = "",
      session,
      invalid = false,
      completed = false;
    for await (const line of createInterface({ input: child.stdout })) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event?.type === "thread.started") {
        if (
          session ||
          typeof event.thread_id !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(event.thread_id)
        )
          invalid = true;
        else session = event.thread_id;
      }
      if (event?.type === "turn.failed") invalid = true;
      if (
        event?.type === "item.completed" &&
        event.item?.type === "agent_message"
      )
        last = String(event.item.text);
      if (event?.type === "turn.completed") completed = true;
    }
    if (
      (await exited) !== 0 ||
      !completed ||
      invalid ||
      (target && (!session || (thread && thread !== session)))
    )
      throw Error(
        probe
          ? "Cloud preflight did not confirm a session. Check the CLI and login. No job issued."
          : "Cloud execution did not complete in the expected session. Check the configured Codex login and job status before retrying.",
      );
    if (probe) {
      if (last.trim() !== digest)
        throw Error(
          "Cloud write check failed. Check workspace permissions and Node. No job issued.",
        );
      await verifySettings(command, { cwd, env }, session, target);
      return session;
    }
    return last;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// Only show predefined failure codes. The untrusted response can repeat the ticket.
const codes = [
  "POLICY",
  "NETWORK",
  "TOOLING",
  "CHECKSUM",
  "CLAIM",
  "CHECKS",
  "NO_CHANGES",
  "SUBMISSION",
  "OTHER",
];
export function verifyReport(state, answer) {
  if (state.state !== "submitted") {
    const code = codes.find((value) => answer.includes("RELAY_" + value));
    throw Error(
      "Cloud task ended without a patch. Job state: " +
        state.state +
        (code ? ". Task reported: " + code : "") +
        ". Check status and cancel before reissuing.",
    );
  }
  if (!/^[a-f0-9]{64}$/.test(state.receipt) || !answer.includes(state.receipt))
    throw Error(
      "The Cloud reply did not confirm the stored receipt. Inspect the task before publishing.",
    );
}

// No project data, URL or ticket goes to the probe. Start with Cloud's
// model selection because -m can produce a read-only VM (issue #1).
export async function prepareCloud(command, profile, target = requirement()) {
  if (!target) return {};
  const nonce = randomBytes(16).toString("hex");
  const probe = [
    "Test whether this Cloud workspace can run a build that creates temporary files.",
    "Use normal permission requests if available. Respect session policy. Do not change settings, use the network, or read other data.",
    "Run this command and reply only with the resulting SHA-256, or READ_ONLY if writes are unavailable.",
    `d=$(mktemp -d ./build-check.XXXXXX) && printf '%s' ${nonce} > "$d/input" && node -e 'console.log(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$d/input" && rm "$d/input" && rmdir "$d"`,
  ].join("\n");
  const thread = await runCloud(probe, command, profile, {
    target,
    digest: hash(nonce),
  });
  return { thread, target };
}

export async function dispatch(options, command, profile) {
  let session;
  const { id, instructions } = await issue(options, async () => {
    session = await prepareCloud(command, profile);
    if (session.target)
      console.error(
        `Verified Cloud ${session.target.model} (${session.target.effort}) and workspace write check.`,
      );
  });
  const answer = await runCloud(
    instructions +
      "\nReturn the entire SHA-256 receipt on success. If unable to submit, report the cause using one of these codes without any private data: " +
      codes.map((value) => "RELAY_" + value).join(", "),
    command,
    profile,
    session,
  );
  const state = JSON.parse(await inspect(id, "status"));
  verifyReport(state, answer);
  return JSON.stringify({
    id,
    ...(session.target && { cloud: session.target }),
    receipt: state.receipt,
    next: "prompt-relay collect " + id,
  });
}
