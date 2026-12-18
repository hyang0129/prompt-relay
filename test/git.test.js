import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  draft,
  git,
  origin,
  policy,
  snapshot,
  validatePatch,
} from "../src/git.js";
import { preview } from "../src/host.js";

function fixture(t) {
  const repo = mkdtempSync(join(tmpdir(), "relay git test "));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const run = (...args) => git(repo, ...args);
  run("init", "-q");
  run("config", "user.email", "test@example.invalid");
  run("config", "user.name", "Relay Test");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src/index.js"), "export default 12\n");
  writeFileSync(join(repo, "root"), "tracked");
  run("add", ".");
  run("commit", "-qm", "base");
  return { repo, run };
}

test("requires explicit path grants and rejects traversal or protected files", () => {
  for (const p of [
    [],
    ["/"],
    ["."],
    ["../x"],
    ["*"],
    ["-n"],
    ["src/../.github"],
    [".github/"],
    ["deploy.js"],
    ["src/.env"],
    ["src//x"],
  ])
    assert.throws(() => policy(p));
  assert.deepEqual(policy(["file name", "nested/src/"]), [
    "file name",
    "nested/src/",
  ]);
});
test("snapshots only committed files and stops on likely credentials and LFS", (t) => {
  const { repo, run } = fixture(t);
  const root = run("rev-parse", "HEAD");
  writeFileSync(join(repo, ".env"), "sensitive file");
  writeFileSync(join(repo, "root"), "dirty worktree");
  assert.equal(snapshot(repo).base, root);
  run("add", ".env");
  run("commit", "-qm", "sensitive file");
  assert.throws(() => snapshot(repo), /sensitive filename/);
  run("rm", ".env");
  for (const line of [
    "-----BEGIN " + "PRIVATE KEY-----",
    "ghp_" + "x".repeat(40),
    "version https://git-lfs.github.com/spec/v1",
  ]) {
    writeFileSync(join(repo, "file.txt"), line + "\n");
    run("add", "file.txt");
    run("commit", "-qm", "invalid content");
    assert.throws(() => snapshot(repo), /credential or LFS/);
  }
});
test("blocks changed paths outside scope, hidden hooks, symlinks and executables", (t) => {
  const { repo, run } = fixture(t);
  const job = { ...snapshot(repo), allow: ["src/"] };
  const patch = () =>
    execFileSync("git", ["diff", "--cached", "--binary"], { cwd: repo });
  for (const path of [
    "root",
    "src/.github/workflows/y.yml",
    "src/.env",
    "src/ship.sh",
    "src/exec",
    "src/link",
  ]) {
    const dest = join(repo, path);
    if (path.includes("workflows"))
      mkdirSync(join(repo, "src/.github/workflows"), { recursive: true });
    if (path === "src/link") symlinkSync("../root", dest);
    else writeFileSync(dest, "changed\n");
    if (path === "src/exec") chmodSync(dest, 0o755);
    run("add", "--", path);
    assert.throws(
      () => validatePatch(job, patch()),
      /Refused file mode|Refused path/,
    );
    run("reset", "--quiet", "HEAD", "--", path);
  }
  assert.throws(
    () => validatePatch(job, Buffer.from("nonsense")),
    /does not apply/,
  );
});
test("refuses a different push host or repo", (t) => {
  const { repo, run } = fixture(t);
  run("remote", "add", "origin", "https://github.com/example/project.git");
  assert.equal(origin(repo), "example/project");
  run(
    "remote",
    "set-url",
    "--push",
    "origin",
    "https://github.com/example/other.git",
  );
  assert.throws(() => origin(repo));
});
test("preview uses only the fixed staging Worker with no bindings", async (t) => {
  const { repo, run } = fixture(t);
  const tree = run("rev-parse", "HEAD^{tree}");
  const job = {
    repo,
    preview: "prompt-relay-preview-sample",
    module: "src/index.js",
  };
  await assert.rejects(
    preview({ ...job, preview: "production" }, tree),
    /No staging/,
  );
  process.env.CLOUDFLARE_API_TOKEN = "test-only";
  process.env.CLOUDFLARE_ACCOUNT_ID = "0".repeat(32);
  await preview(job, tree, async (url, options) => {
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/" +
        "0".repeat(32) +
        "/workers/scripts/prompt-relay-preview-sample",
    );
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body.get("metadata")).bindings, []);
    assert.equal(
      await options.body.get("worker.mjs").text(),
      "export default 12\n",
    );
    return Response.json({ success: true });
  });
});

test("publishes only a job branch, keeps the private brief out of commits and reuses a draft", (t) => {
  const { repo, run } = fixture(t);
  const base = run("rev-parse", "HEAD");
  const bin = join(repo, "tools"),
    bare = join(repo, "remote.git");
  mkdirSync(bin);
  run("init", "--bare", "-q", bare);
  run("remote", "add", "origin", bare);
  const original = process.env.PATH;
  const actual = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  // Only the reported GitHub URL and gh are simulated. Ref updates go to the local bare repository.
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      'case " $* " in *" remote get-url "*) echo https://github.com/example/project.git; exit 0;; esac',
      'exec "' + actual + '" "$@"',
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      "set -eu",
      'case "$2" in create) test ! -e tools/created; touch tools/created;; list) test -e tools/created;; *) exit 1;; esac',
      "echo https://github.com/example/project/pull/1",
    ].join("\n"),
    { mode: 0o755 },
  );
  process.env.PATH = bin + ":" + original;
  t.after(() => {
    process.env.PATH = original;
  });
  const job = {
    repo,
    base,
    id: "d".repeat(32),
    target: "example/project",
    task: "PRIVATE BRIEF",
  };
  writeFileSync(join(repo, "root"), "updated");
  run("add", "root");
  const tree = run("write-tree");
  assert.throws(() => draft({ ...job, target: undefined }, tree), /not issued/);
  assert.equal(draft(job, tree), "https://github.com/example/project/pull/1");
  assert.equal(draft(job, tree), "https://github.com/example/project/pull/1");
  assert.equal(run("rev-parse", "HEAD"), base);
  assert.equal(
    git(bare, "for-each-ref", "--format=%(refname)"),
    "refs/heads/prompt-relay/" + job.id,
  );
  assert(!git(bare, "log", "--all", "--format=%s").includes("PRIVATE BRIEF"));
  assert.throws(
    () => draft(job, run("rev-parse", "HEAD^{tree}")),
    /different contents/,
  );
});
