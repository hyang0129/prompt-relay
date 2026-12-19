#!/usr/bin/env node
import { cloudDoctor, dispatch } from "../src/cloud.js";
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import {
  issue,
  enroll,
  inspect,
  setup,
  doctor,
  collect,
  publish,
} from "../src/host.js";

process.umask(0o077);
const help = `Prompt Relay
  setup [--update | --replace https://prompt-relay-....workers.dev]
  enroll URL | setup --pair NAME=DIGEST | setup --unpair NAME
  doctor
  issue --repo PATH --allow FILE_OR_DIRECTORY/ [--allow ...] --task TEXT
        [--ref HEAD] [--checks TEXT] [--pr] [--preview NAME --module FILE]
        Use --task-file FILE instead of --task for longer briefs.
  cloud [same options as issue]  Send directly to the configured Codex Cloud account
  status ID | cancel ID
  collect ID [--wait] [--repo PATH]
  pr ID --sha SHA256 | preview ID --sha SHA256

Only issue writes a private prompt to stdout. Keep it out of logs.
See README.md for trust boundaries, account setup and replacement machines.`;
const str = { type: "string" },
  bool = { type: "boolean" };
const commands = {
  setup: { update: bool, replace: str, pair: str, unpair: str },
  enroll: {},
  doctor: {},
  issue: {
    repo: str,
    allow: { ...str, multiple: true },
    task: str,
    "task-file": str,
    ref: str,
    checks: str,
    pr: bool,
    preview: str,
    module: str,
  },
  status: {},
  cancel: {},
  collect: { repo: str, wait: bool },
  pr: { sha: str },
  preview: { sha: str },
};
commands.cloud = commands.issue;
async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!action || action === "--help" || action === "help") return help;
  if (!Object.hasOwn(commands, action)) throw Error(help);
  const { positionals, values } = parseArgs({
    args,
    options: commands[action],
    allowPositionals: true,
  });
  const needsJob = !["setup", "doctor", "issue", "cloud"].includes(action);
  if (positionals.length !== Number(needsJob)) throw Error(help);
  const [id] = positionals;
  if (action === "enroll") return enroll(id);
  if (action === "setup") return setup(values);
  const cmd = process.env.PROMPT_RELAY_CODEX,
    profile = process.env.PROMPT_RELAY_CODEX_HOME;
  if (action === "doctor") {
    const ready = await doctor();
    return cmd ||
      process.env.PROMPT_RELAY_MODEL ||
      process.env.PROMPT_RELAY_EFFORT
      ? ready + "\n" + cloudDoctor(cmd, profile)
      : ready;
  }
  if (action === "issue" || action === "cloud") {
    if (values["task-file"])
      values.task = readFileSync(values["task-file"], "utf8");
    if (action === "cloud" && (!cmd || !profile))
      throw Error(
        "Set PROMPT_RELAY_CODEX and PROMPT_RELAY_CODEX_HOME to select a Cloud account before issuing a job.",
      );
    if (action === "cloud") return dispatch(values, cmd, profile);
    return (await issue(values)).instructions;
  }
  if (action === "collect") return collect(id, values);
  if (action === "pr" || action === "preview")
    return publish(action, id, values.sha);
  return inspect(id, action);
}
try {
  console.log(await main());
} catch (error) {
  console.error(
    error.status != null
      ? "External command failed. Check Git repository, identity, permissions and tool versions."
      : error.message,
  );
  process.exitCode = 1;
}
