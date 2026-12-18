#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import {
  issue,
  inspect,
  setup,
  doctor,
  collect,
  publish,
} from "../src/host.js";

process.umask(0o077);
const help = `Prompt Relay
  setup [--update | --replace https://prompt-relay-....workers.dev]
  doctor
  issue --repo PATH --allow FILE_OR_DIRECTORY/ [--allow ...] --task TEXT
        [--ref HEAD] [--checks TEXT] [--pr] [--preview NAME --module FILE]
        Use --task-file FILE instead of --task for longer briefs.
  status ID | cancel ID
  collect ID [--wait] [--repo PATH]
  pr ID --sha SHA256 | preview ID --sha SHA256

Only issue writes a private prompt to stdout. Keep it out of logs.
See README.md for trust boundaries, account setup and replacement machines.`;
const str = { type: "string" },
  bool = { type: "boolean" };
const commands = {
  setup: { update: bool, replace: str },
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
async function main() {
  const [action, ...args] = process.argv.slice(2);
  if (!action || action === "--help" || action === "help") return help;
  if (!Object.hasOwn(commands, action)) throw Error(help);
  const { positionals, values } = parseArgs({
    args,
    options: commands[action],
    allowPositionals: true,
  });
  const needsJob = !["setup", "doctor", "issue"].includes(action);
  if (positionals.length !== Number(needsJob)) throw Error(help);
  const [id] = positionals;
  if (action === "setup") return setup(values);
  if (action === "doctor") return doctor();
  if (action === "issue") {
    if (values["task-file"])
      values.task = readFileSync(values["task-file"], "utf8");
    return issue(values);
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
