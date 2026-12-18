// Run the actual printed bootstrap, in a clean shell against a local Worker.
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { localServer } from "./local.js";
import { project, hash } from "../src/host.js";
const execute = promisify(execFile);
const root = mkdtempSync(join(tmpdir(), "relay-demo-"));
const host = join(root, "host"),
  vm = join(root, "vm"),
  repo = join(root, "source");
const key = randomBytes(32).toString("hex");
const mf = localServer(key);
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  NO_PROXY: "127.0.0.1",
};
for (const directory of [host, repo, vm]) mkdirSync(directory, { mode: 0o700 });
async function run(dir, cmd, ...args) {
  const result = await execute(cmd, args, {
    cwd: dir,
    env: {
      ...env,
      HOME: dir === vm ? vm : host,
      ...(dir === host ? { PROMPT_RELAY_HOME: host } : {}),
    },
    timeout: 30000,
  });
  return result.stdout.trim();
}
const git = (...args) => run(repo, "git", ...args);
const relay = (...args) =>
  run(host, process.execPath, join(project, "bin/relay.js"), ...args);
try {
  const url = (await mf.ready).origin;
  writeFileSync(join(host, "config.json"), JSON.stringify({ url, key }), {
    mode: 0o600,
  });
  await git("init", "-q", "-b", "main");
  await git("config", "user.email", "demo@example.invalid");
  await git("config", "user.name", "Relay demo");
  writeFileSync(join(repo, "demo.txt"), "old history\n");
  await git("add", "demo.txt");
  await git("commit", "-qm", "history");
  writeFileSync(join(repo, "demo.txt"), "base\n");
  await git("commit", "-qam", "base");
  const base = await git("rev-parse", "HEAD");
  const instructions = await relay(
    "issue",
    "--repo",
    repo,
    "--allow",
    "demo.txt",
    "--allow",
    "image.bin",
    "--task",
    "Change two fixture files",
  );
  assert(!instructions.includes(key));
  const id = instructions.match(/jobs\/([a-f0-9]{32})/)[1];
  const shell = instructions.split("~~~sh\n")[1].split("\n~~~")[0];
  // Supply the generated code via stdin. Avoid placing the one-use ticket in argv.
  const child = execFile("/bin/sh", [], {
    cwd: vm,
    env: { ...env, HOME: vm },
    timeout: 30000,
  });
  const complete = new Promise((resolve, reject) => {
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (n) =>
      n === 0
        ? resolve()
        : reject(
            Error(
              "Bootstrap failed: " + err.replace(/[0-9a-f]{64}/g, "[redacted]"),
            ),
          ),
    );
  });
  child.stdin.end(shell + "\n");
  await complete;
  const taskGit = (...args) => run(vm, "git", "-C", "checkout", ...args);
  assert.equal(await taskGit("rev-list", "--count", "--all"), "1");
  assert.equal(await taskGit("remote"), "");
  assert.equal(
    await taskGit("rev-parse", "HEAD^{tree}"),
    await git("rev-parse", "HEAD^{tree}"),
  );
  writeFileSync(join(vm, "checkout/demo.txt"), "updated\n");
  writeFileSync(join(vm, "checkout/image.bin"), Buffer.from([0, 1, 2, 255]));
  await taskGit("add", "--", "demo.txt", "image.bin");
  const expected = await taskGit("write-tree");
  const receipt = await run(
    vm,
    process.execPath,
    "--use-env-proxy",
    "task.mjs",
    "submit",
  );
  assert(!existsSync(join(vm, ".return-key")));
  const out = JSON.parse(await relay("collect", id));
  assert(receipt.includes(out.sha256));
  assert.equal(out.sha256, hash(readFileSync(out.patch)));
  assert.equal(
    JSON.parse(readFileSync(join(host, id + ".json"))).resultTree,
    expected,
  );
  assert.equal(await git("rev-parse", "HEAD"), base);
  assert.equal(await git("status", "--porcelain"), "");
  await relay("cancel", id);
  console.log(
    "Demo passed. The generated prompt fetched a verified helper, cloned just one commit and returned a checked text + binary patch. Source worktree unchanged.",
  );
} finally {
  await mf.dispose();
  rmSync(root, { recursive: true, force: true });
}
