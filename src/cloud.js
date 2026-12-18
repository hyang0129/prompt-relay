import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { inspect } from "./host.js";

// Stream the private prompt on stdin. Raw CLI events can contain the full bootstrap.
export async function runCloud(instructions, command, profile) {
  const cwd = mkdtempSync(join(tmpdir(), "relay-cloud-"));
  try {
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
    const child = spawn(
      command,
      [
        "exec",
        "--cloud",
        "--json",
        "--skip-git-repo-check",
        ...(process.env.PROMPT_RELAY_MODEL
          ? ["-m", process.env.PROMPT_RELAY_MODEL]
          : []),
        "-",
      ],
      { cwd, env, stdio: ["pipe", "pipe", "ignore"] },
    );
    const exited = new Promise((resolve) => {
      child.once("error", () => resolve(-1));
      child.once("close", (code) => resolve(code));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(instructions + "\n");
    let last = "",
      completed = false;
    for await (const line of createInterface({ input: child.stdout })) {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        event.type === "item.completed" &&
        event.item?.type === "agent_message"
      )
        last = String(event.item.text);
      if (event.type === "turn.completed") completed = true;
    }
    if ((await exited) !== 0 || !completed)
      throw Error(
        "Cloud execution did not complete. Check the configured Codex login and job status before retrying.",
      );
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

export async function dispatch({ instructions, id }, command, profile) {
  const answer = await runCloud(
    instructions +
      "\nReturn the entire SHA-256 receipt on success. If unable to submit, report the cause using one of these codes without any private data: " +
      codes.map((value) => "RELAY_" + value).join(", "),
    command,
    profile,
  );
  const state = JSON.parse(await inspect(id, "status"));
  verifyReport(state, answer);
  return JSON.stringify({
    id,
    receipt: state.receipt,
    next: "prompt-relay collect " + id,
  });
}
