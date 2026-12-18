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
      ["exec", "--cloud", "--json", "--skip-git-repo-check", "-"],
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

export async function dispatch({ instructions, id }, command, profile) {
  const answer = await runCloud(instructions, command, profile);
  const state = JSON.parse(await inspect(id, "status"));
  if (state.state !== "submitted")
    throw Error("Cloud task ended without a patch. Job state: " + state.state);
  if (!answer.includes(state.receipt))
    throw Error(
      "The Cloud reply did not confirm the stored receipt. Inspect the task before publishing.",
    );
  return JSON.stringify({
    id,
    receipt: state.receipt,
    next: "prompt-relay collect " + id,
  });
}
