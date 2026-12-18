import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  lstatSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { project } from "../src/host.js";
import { runCloud, verifyReport } from "../src/cloud.js";

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay's tests-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Cloud prompts use stdin, the chosen profile and an empty workspace without inherited provider credentials", async (t) => {
  const home = temp(t);
  const fake = join(home, "fake-codex");
  const ticket = "private test prompt";
  writeFileSync(
    fake,
    `#!/usr/bin/env node
const fs = require('node:fs');
const info = JSON.stringify({args:process.argv.slice(2), cwd:process.cwd(), files:fs.readdirSync('.'), profile:process.env.CODEX_HOME, inherited:!!process.env.GITHUB_TOKEN, input:fs.readFileSync(0,'utf8')});
console.error("do not echo stderr");
console.log('irrelevant');
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text: info}}));
console.log(JSON.stringify({type:'turn.completed'}));
`,
    { mode: 0o700 },
  );
  const original = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test";
  t.after(() => {
    if (original === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = original;
  });
  const { cwd, ...result } = JSON.parse(await runCloud(ticket, fake, home));
  assert.deepEqual(result, {
    args: ["exec", "--cloud", "--json", "--skip-git-repo-check", "-"],
    files: [],
    profile: home,
    inherited: false,
    input: ticket + "\n",
  });
  assert(!existsSync(cwd));
});

test("failed Cloud runs never echo the prompt or raw events", async (t) => {
  const home = temp(t),
    fake = join(home, "fake-codex");
  writeFileSync(
    fake,
    '#!/bin/sh\ncat >&2\necho \'{"type":"error","message":"secret"}\'\nexit 1\n',
    { mode: 0o700 },
  );
  for (const cmd of [fake, join(home, "missing")])
    await assert.rejects(
      runCloud("secret", cmd, home),
      (error) =>
        /did not complete/.test(error.message) &&
        !error.message.includes("secret"),
    );
});

test("the launcher and harness install is idempotent and preserves shared instructions", (t) => {
  const home = temp(t);
  const env = { PATH: process.env.PATH, HOME: home };
  const profile = join(home, ".second"),
    state = join(home, "my state");
  const codex = join(home, ".codex"),
    claude = join(home, ".claude");
  for (const dir of [
    profile,
    codex,
    claude,
    join(home, ".agents"),
    join(claude, "skills"),
  ])
    mkdirSync(dir);
  const shared = join(home, "instructions");
  writeFileSync(shared, "Keep this.\n");
  for (const dir of [codex, claude])
    symlinkSync(shared, join(dir, "AGENTS.md"));
  symlinkSync(join(claude, "skills"), join(home, ".agents/skills"));
  const shim = join(claude, "CLAUDE.md");
  writeFileSync(shim, "@AGENTS.md\n");
  const install = () =>
    spawnSync(
      process.execPath,
      [
        join(project, "scripts/install-host.js"),
        "--state",
        state,
        "--agents",
        "--codex",
        process.execPath,
        "--profile",
        profile,
        "--tmp",
        home,
      ],
      { env, encoding: "utf8" },
    );
  for (let i = 0; i < 2; i++) {
    const result = install();
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(readFileSync(shim, "utf8"), "@AGENTS.md\n");
  assert(lstatSync(join(codex, "AGENTS.md")).isSymbolicLink());
  assert(readFileSync(shared, "utf8").startsWith("Keep this.\n"));
  for (const path of [shared, join(profile, "AGENTS.md")])
    assert.equal(
      readFileSync(path, "utf8").match(/prompt-relay:start/g).length,
      1,
    );
  const skill = join(claude, "skills/prompt-relay/SKILL.md");
  assert.equal(
    readFileSync(skill, "utf8"),
    readFileSync(join(project, "skills/prompt-relay/SKILL.md"), "utf8"),
  );
  const launcher = join(home, ".local/bin/prompt-relay");
  assert.equal(statSync(launcher).mode & 0o777, 0o700);
  const run = spawnSync(
    launcher,
    ["enroll", "https://prompt-relay-0123456789ab.example.workers.dev"],
    { env, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^[0-9a-f]{64}\n$/);
  assert(existsSync(join(state, "config.json")));
  writeFileSync(skill, "custom skill");
  assert.notEqual(install().status, 0);
  assert.equal(readFileSync(skill, "utf8"), "custom skill");
  writeFileSync(launcher, "custom launcher");
  assert.notEqual(install().status, 0);
  assert.equal(readFileSync(launcher, "utf8"), "custom launcher");
});

test("Cloud report validation requires a matching receipt and discloses only known error codes", () => {
  const receipt = "b".repeat(64);
  const submitted = { state: "submitted", receipt };
  verifyReport(submitted, "Success: " + receipt);
  assert.throws(() => verifyReport(submitted, "other"), /did not confirm/);
  assert.throws(
    () => verifyReport({ state: "submitted" }, "undefined"),
    /did not confirm/,
  );
  assert.throws(
    () => verifyReport({ state: "issued" }, "RELAY_NETWORK private"),
    (err) =>
      err.message.includes("NETWORK") && !err.message.includes("private"),
  );
  assert.throws(
    () => verifyReport({ state: "claimed" }, "RELAY_private"),
    (err) => !err.message.includes("private"),
  );
});
