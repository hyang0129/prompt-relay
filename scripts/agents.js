import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { project } from "../src/host.js";

const start = "<!-- prompt-relay:start -->";
const end = "<!-- prompt-relay:end -->";
export const guide = [
  start,
  "## Prompt Relay",
  "",
  "For user-authorized personal Codex Cloud handoffs from this host, read",
  "`~/.agents/skills/prompt-relay/SKILL.md` and run `~/.local/bin/prompt-relay doctor`.",
  "Use the installed `cloud` command with the configured account. The VM needs no",
  "plugins or provider credentials. The full committed tree is shared. `--allow`",
  "limits returned files only. Never display or log the one-time prompt. Collect",
  "and verify on the issuing host. Publishing requires separate authorization.",
  "Keep employer work separate.",
  end,
].join("\n");

const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const target = (path) => (existsSync(path) ? realpathSync(path) : path);

export function agentFiles(home, profile) {
  const files = new Map();
  const skill = read(join(project, "skills/prompt-relay/SKILL.md"));
  if (!skill) throw Error("Missing bundled prompt-relay skill.");
  for (const dir of [".agents", ".claude"]) {
    const path = join(home, dir, "skills/prompt-relay/SKILL.md");
    const current = read(path);
    if (
      current &&
      current !== skill &&
      !current.includes("<!-- installed by prompt-relay -->")
    )
      throw Error("Refusing to replace an unrelated skill: " + path);
    files.set(path, skill);
  }
  const codex = join(home, ".codex/AGENTS.md");
  const instructions = new Set([target(codex)]);
  if (profile) instructions.add(target(join(profile, "AGENTS.md")));
  const claude = join(home, ".claude/CLAUDE.md");
  const shared = join(home, ".claude/AGENTS.md");
  if (
    !/^@AGENTS\.md\s*$/m.test(read(claude)) ||
    target(shared) !== target(codex)
  )
    instructions.add(target(claude));
  for (const path of instructions) {
    const value = read(path);
    const first = value.indexOf(start);
    const last = value.indexOf(end);
    if (first === -1 && last === -1) {
      files.set(path, value + (value ? "\n\n" : "") + guide + "\n");
    } else {
      if (
        first < 0 ||
        last < first ||
        value.lastIndexOf(start) !== first ||
        value.lastIndexOf(end) !== last
      )
        throw Error("Check the existing Prompt Relay markers in " + path);
      files.set(
        path,
        value.slice(0, first) + guide + value.slice(last + end.length),
      );
    }
  }
  return files;
}
