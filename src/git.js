import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  statSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const identity = {
  GIT_AUTHOR_NAME: "Relay",
  GIT_AUTHOR_EMAIL: "snapshot@example.invalid",
  GIT_COMMITTER_NAME: "Relay",
  GIT_COMMITTER_EMAIL: "snapshot@example.invalid",
};
const safe = [
  "--no-replace-objects",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "commit.gpgsign=false",
];
function run(repo, args, extra = {}, input) {
  const env = { ...process.env };
  for (const name of Object.keys(env))
    if (
      /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(
        name,
      )
    )
      delete env[name];
  const bytes = execFileSync("git", [...safe, ...args], {
    cwd: repo,
    env: { ...env, ...extra },
    input,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 ** 2,
  });
  return bytes;
}
export const git = (repo, ...args) => run(repo, args).toString().trim();
const temp = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), "prompt-relay-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
function paths(bytes) {
  return new TextDecoder("utf-8", { fatal: true })
    .decode(bytes)
    .split("\0")
    .filter(Boolean);
}
const secretName =
  /(^|\/)(?:\.env(?:\..+)?|\.dev\.vars.*|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)|credentials\.json|[^/]*\.(?:pem|key|pfx|p12))$/i;
const denied =
  /(^|\/)(?:\.git[^/]*|\.husky|\.circleci|\.buildkite|\.vscode|\.idea|\.codex|\.agents|node_modules|deploy(?:[.-][^/]*)?|ship(?:[.-][^/]*)?|wrangler\.[^/]+|AGENTS\.md|CODEOWNERS)(\/|$)/i;
const markers =
  "-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----|github_pat_[A-Za-z0-9_]{32,}|gh[pousr]_[A-Za-z0-9]{32,}|AKIA[A-Z0-9]{16}|sk-[a-zA-Z0-9_-]{40,}|^version https://git-lfs.github.com/spec/v1$";
function scan(repo, tree) {
  const entries = paths(run(repo, ["ls-tree", "-r", "-z", tree]));
  if (!entries.length) throw Error("No tracked files in snapshot.");
  for (const entry of entries) {
    const name = entry.slice(entry.indexOf("\t") + 1);
    if (
      secretName.test(name) &&
      !/(?:\.sample|\.example|\.template)$/i.test(name)
    )
      throw Error("Blocked sensitive filename " + JSON.stringify(name));
    if (!entry.startsWith("100"))
      throw Error(
        "Submodules and symlinks are unsupported: " + JSON.stringify(name),
      );
  }
  let matches;
  try {
    matches = run(repo, [
      "grep",
      "--no-textconv",
      "-l",
      "-z",
      "-I",
      "-E",
      "-e",
      markers,
      tree,
      "--",
    ]);
  } catch (e) {
    if (e.status === 1) return;
    throw e;
  }
  if (matches.length)
    throw Error(
      "Possible credential or LFS pointer in " +
        JSON.stringify(paths(matches)[0]) +
        "; export stopped.",
    );
}

export function policy(names) {
  if (!names?.length)
    throw Error(
      "Set --allow FILE or --allow DIRECTORY/ for the returned patch.",
    );
  for (const name of names) {
    if (
      !name ||
      /^[/-]|[\\\x00-\x1f\x7f*?]/.test(name) ||
      name
        .replace(/\/$/, "")
        .split("/")
        .some((v) => !v || v === "." || v === "..") ||
      denied.test(name) ||
      secretName.test(name)
    )
      throw Error("Invalid or protected path " + JSON.stringify(name));
  }
  return names;
}

export function snapshot(source, ref = "HEAD") {
  if (ref.startsWith("-")) throw Error("Invalid base ref");
  const repo = realpathSync(git(source, "rev-parse", "--show-toplevel"));
  const base = git(repo, "rev-parse", "--verify", ref + "^{commit}");
  const tree = git(repo, "rev-parse", base + "^{tree}");
  scan(repo, tree);
  return temp((dir) => {
    const gitDir = join(dir, "scratch.git");
    git(
      dir,
      "init",
      "-q",
      "--bare",
      "--object-format=" + git(repo, "rev-parse", "--show-object-format"),
      gitDir,
    );
    const objects = git(
      repo,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    );
    const env = {
      ...identity,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(objects),
    };
    const root = run(gitDir, ["commit-tree", tree, "-m", "Task snapshot"], env)
      .toString()
      .trim();
    run(gitDir, ["update-ref", "refs/heads/task", root], env);
    const file = join(dir, "source.bundle");
    run(gitDir, ["bundle", "create", file, "refs/heads/task"], env);
    if (statSync(file).size > 96 * 1024 ** 2)
      throw Error("Compressed snapshot exceeds 96 MiB.");
    return { repo, base, tree, bytes: readFileSync(file) };
  });
}

export function validatePatch(job, patch) {
  if (!patch.length || patch.length > 8 * 1024 ** 2)
    throw Error("Invalid patch size");
  const { repo, base, allow } = job;
  policy(allow);
  if (git(repo, "rev-parse", base + "^{tree}") !== job.tree)
    throw Error("Base tree changed");
  return temp((dir) => {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    const indexed = (args, input) => run(repo, args, env, input);
    indexed(["read-tree", base]);
    try {
      indexed(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
    } catch {
      throw Error("Patch does not apply cleanly to pinned base");
    }
    const tree = indexed(["write-tree"]).toString().trim();
    const names = paths(
      run(repo, [
        "diff-tree",
        "-r",
        "-z",
        "--no-renames",
        "--name-only",
        job.tree,
        tree,
        "--",
      ]),
    );
    if (!names.length) throw Error("No changes");
    for (const name of names) {
      if (
        denied.test(name) ||
        secretName.test(name) ||
        /[\\\x00-\x1f\x7f]/.test(name) ||
        !allow.some((a) => (a.endsWith("/") ? name.startsWith(a) : a === name))
      )
        throw Error("Refused path " + JSON.stringify(name));
    }
    const raw = paths(
      run(repo, [
        "diff-tree",
        "-r",
        "-z",
        "--raw",
        "--no-renames",
        job.tree,
        tree,
        "--",
      ]),
    );
    for (let i = 0; i < raw.length; i += 2) {
      const [before, after] = raw[i].slice(1).split(" ");
      if (
        after !== "000000" &&
        ((after === "100755" && before !== "100755") ||
          !["100644", "100755"].includes(after))
      )
        throw Error("Refused file mode");
    }
    scan(repo, tree);
    return { tree, names };
  });
}

export function origin(repo) {
  const url = git(repo, "remote", "get-url", "origin");
  const push = git(repo, "remote", "get-url", "--push", "--all", "origin");
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(
      url,
    );
  if (!match || url !== push)
    throw Error("Expected one matching github.com origin for fetch and push.");
  return match[1];
}

export function draft(job, tree) {
  const { repo, id, base, target } = job;
  if (!target || origin(repo) !== target)
    throw Error("Job was not issued for this GitHub repository.");
  const branch = "prompt-relay/" + id,
    ref = "refs/heads/" + branch;
  const gh = (...args) =>
    execFileSync("gh", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  // Keep private task descriptions out of public commits and PR metadata.
  const title = "Review relay changes " + id.slice(0, 8);
  const remote = git(repo, "ls-remote", "--refs", "origin", ref).split("\t")[0];
  if (remote) {
    git(repo, "fetch", "--no-tags", "origin", ref);
    if (git(repo, "show", "-s", "--format=%T %P", remote) !== tree + " " + base)
      throw Error("Remote branch already exists with different contents.");
    const existing = gh(
      "pr",
      "list",
      "--repo",
      target,
      "--head",
      branch,
      "--state",
      "all",
      "--json",
      "url",
      "--jq",
      ".[0].url // empty",
    );
    if (existing) return existing;
  } else {
    const commit = git(repo, "commit-tree", tree, "-p", base, "-m", title);
    git(
      repo,
      "push",
      "--force-with-lease=" + ref + ":",
      "origin",
      commit + ":" + ref,
    );
  }
  return gh(
    "pr",
    "create",
    "--repo",
    target,
    "--draft",
    "--head",
    branch,
    "--title",
    title,
    "--body",
    "Returned patch for job " +
      id +
      " against " +
      base +
      ". Review changes and run project checks before merging.",
  );
}
