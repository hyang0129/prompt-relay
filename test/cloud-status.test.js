import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { checkOverview, cloudRequirement } from "../src/cloud-status.js";
import { prepareCloud, runCloud } from "../src/cloud.js";
import { project } from "../src/host.js";

const target = { model: "gpt-6.3-astra", effort: "high" };
const id = "01234567-89ab-cdef-0123-456789abcdef";
const overview = `  >_ Session status        v0.180.0-alpha.8
  Overview   Configuration   Session
  Server:              Cloud
  Model:               GPT-6.3 Astra (reasoning high)
  Limits:              data not available yet`;

test("verify the Cloud status card, including server, exact model and effort", () => {
  checkOverview(overview, target);
  checkOverview(overview.replace("6.3 Astra", "6.3-Astra"), target);
  for (const card of [
    "",
    overview.replace("Cloud", "Local"),
    overview.replace("6.3", "6.2"),
    overview.replace("high", "xhigh"),
    overview.replace(" (reasoning high)", ""),
    overview.replace(">_ Session status", ""),
  ]) {
    assert.throws(() => checkOverview(card, target), /did not confirm/);
  }
});

test("the launcher records a validated model requirement with High by default", (t) => {
  assert.equal(cloudRequirement(), undefined);
  assert.deepEqual(cloudRequirement(target.model), target);
  assert.throws(() => cloudRequirement(undefined, "high"));
  assert.throws(() => cloudRequirement(target.model, "auto"));
  assert.throws(() => cloudRequirement("gpt-6.3-astra\n"));
  const home = temporary(t);
  const result = spawnSync(
    process.execPath,
    [
      join(project, "scripts/install-host.js"),
      "--codex",
      process.execPath,
      "--profile",
      home,
      "--model",
      target.model,
    ],
    { env: { HOME: home, PATH: process.env.PATH } },
  );
  assert.equal(result.status, 0);
  const script = readFileSync(join(home, ".local/bin/prompt-relay"), "utf8");
  assert.match(script, /export PROMPT_RELAY_MODEL='gpt-6\.3-astra'/);
  assert.match(script, /export PROMPT_RELAY_EFFORT='high'/);
});

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "relay check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Run the real child-process pipeline without a Cloud account or terminal.
function setup(
  t,
  {
    card = overview,
    session = id,
    readOnly = false,
    resumed = id,
    effort = true,
  } = {},
) {
  const home = temporary(t),
    command = join(home, "codex");
  const path = process.env.PATH;
  process.env.PATH = home + ":" + path;
  t.after(() => {
    process.env.PATH = path;
  });
  const executable = (name, body) =>
    writeFileSync(name, "#!/usr/bin/env node\n" + body, { mode: 0o700 });
  executable(
    command,
    `
    const fs=require("node:fs");
    const args=process.argv.slice(2);
    if (args.includes('--help')) {console.log(${JSON.stringify(effort ? "--effort <LEVEL>" : "--model")});process.exit(0)}
    const resume=args[1]==='resume';
    const expected=["exec",...(resume?["resume","${id}"]:[]),"--cloud","--json","--skip-git-repo-check","--effort","high","-"];
    if(JSON.stringify(args)!==JSON.stringify(expected)) process.exit(1);
    const input=fs.readFileSync(0,'utf8');
    const nonce=input.match(/printf '%s' ([a-f0-9]{32}) /)?.[1];
    if(resume ? input.trim()!=="private test message" : !nonce || input.includes('private test message')) process.exit(1);
    const text=resume?"done":${readOnly}?"READ_ONLY":require('node:crypto').createHash('sha256').update(nonce).digest('hex');
    console.log(JSON.stringify({type:"thread.started",thread_id:resume?"${resumed}":"${id}"}));
    console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));
    console.log(JSON.stringify({type:"turn.completed"}));
  `,
  );
  executable(
    join(home, "tmux"),
    `
    const fs=require('node:fs');
    const args=process.argv.slice(2);
    const mark=process.env.CODEX_HOME+'/terminal';
    if (args[0]==='-V') console.log('tmux 3.8');
    else if (args.includes("new-session")) {
      if(!args.includes("--cloud")||!args.includes("resume")||args.at(-1)!=="${id}") process.exit(1);
      fs.writeFileSync(mark,'ready');
    } else if (args.includes('send-keys')) fs.writeFileSync(mark,args.at(-1));
    else if (args.includes('capture-pane')) {
      const state=fs.readFileSync(mark,'utf8');
      console.log(state==='ready'?'Ask Codex to do anything':state==='Enter'?${JSON.stringify(card)}:'>_ Session status\\nSession: ${session}');
    } else if(args.includes('kill-server')) fs.unlinkSync(mark);
  `,
  );
  return { command, home };
}

test("one verified Cloud thread is resumed with High and without -m", async (t) => {
  const { command, home } = setup(t);
  const check = await prepareCloud(command, home, target);
  assert.deepEqual(check, { thread: id, target });
  assert(!existsSync(join(home, "terminal")));
  assert.equal(
    await runCloud("private test message", command, home, check),
    "done",
  );
});

for (const [name, options, error] of [
  ["read-only workspace", { readOnly: true }, /write check failed/],
  [
    "wrong Cloud effort",
    { card: overview.replace("high", "low") },
    /did not confirm/,
  ],
  [
    "wrong status session",
    { session: id.replace("0123", "1111") },
    /ID did not match/,
  ],
  ["unsupported CLI", { effort: false }, /--effort support/],
])
  test("stop before issuing a job for " + name, (t) => {
    const { command, home } = setup(t, options);
    const repo = join(home, "repo");
    mkdirSync(repo);
    const git = (...args) => {
      const result = spawnSync(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "user.name=Relay",
          "-c",
          "user.email=test@example.invalid",
          ...args,
        ],
        { cwd: repo },
      );
      assert.equal(result.status, 0);
    };
    git("init", "-q");
    writeFileSync(join(repo, "file"), "fixture\n");
    git("add", "file");
    git("commit", "-qm", "test");
    writeFileSync(
      join(home, "config.json"),
      JSON.stringify({ url: "http://127.0.0.1:1", key: "1".repeat(64) }),
    );
    const result = spawnSync(
      process.execPath,
      [
        join(project, "bin/relay.js"),
        "cloud",
        "--repo",
        repo,
        "--allow",
        "file",
        "--task",
        "private test message",
      ],
      {
        env: {
          HOME: home,
          PATH: process.env.PATH,
          PROMPT_RELAY_HOME: home,
          PROMPT_RELAY_CODEX: command,
          PROMPT_RELAY_CODEX_HOME: home,
          PROMPT_RELAY_MODEL: target.model,
        },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
    assert(!result.stderr.includes("private test message"));
    assert.equal(result.stdout, "");
    assert(!existsSync(join(home, "terminal")));
  });

test("fail if exec resumes an unexpected thread", async (t) => {
  const { command, home } = setup(t, { resumed: id.replace("0123", "ffff") });
  await assert.rejects(
    runCloud("private test message", command, home, { target, thread: id }),
    /expected session/,
  );
});
