import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

export function cloudRequirement(model, effort) {
  if (model === undefined && effort === undefined) return;
  effort ??= "high";

  if (
    !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(model || "") ||
    !["low", "medium", "high", "xhigh"].includes(effort)
  )
    throw Error("Supply a Cloud model ID and a supported reasoning effort.");
  return { model, effort };
}

function local(command, args, options) {
  const result = spawnSync(command, args, {
    ...options,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
  });
  return result.status === 0 ? result.stdout : null;
}

export function checkTools(command, options) {
  if (!local(command, ["exec", "--help"], options)?.includes("--effort"))
    throw Error(
      "Verified Cloud jobs need Codex exec with --effort support. Check the configured CLI.",
    );
  if (!local("tmux", ["-V"], options))
    throw Error("Install tmux on this host to verify Cloud settings.");
}

export function checkOverview(screen, expected) {
  const heading = screen.lastIndexOf(">_ Session status");
  const status = heading < 0 ? "" : screen.slice(heading);
  const model =
    /^\s*Model:\s+([A-Za-z0-9. -]+) \(reasoning ([a-z]+)\)\s*$/m.exec(status);
  if (
    !/^\s*Server:\s+Cloud\s*$/m.test(status) ||
    model?.[1].toLowerCase().replaceAll(" ", "-") !== expected.model ||
    model?.[2] !== expected.effort
  )
    throw Error(
      `Cloud did not confirm ${expected.model} (${expected.effort}). No job issued.`,
    );
}

// exec --json only announces a thread ID. Read the Cloud client's /status
// before issuing a ticket. Never open the private task in the terminal.
export async function verifySettings(command, options, thread, expected) {
  // One isolated tmux server, empty directory and clean environment per check.
  const socket = join(options.cwd, "status.sock");
  const tmux = (...args) =>
    local("tmux", ["-S", socket, "-f", "/dev/null", ...args], options);
  const unavailable = () =>
    Error(
      "Unable to read Codex Cloud /status. Check the CLI and login. No job issued.",
    );
  const keys = (...args) => {
    if (tmux("send-keys", ...args) === null) throw unavailable();
  };
  const screen = async (pattern) => {
    const deadline = Date.now() + 30000;
    do {
      const pane = tmux("capture-pane", "-p");
      if (pane === null) throw unavailable();
      if (pattern.test(pane)) return pane;
      await wait(200);
    } while (Date.now() < deadline);
    throw unavailable();
  };
  try {
    if (
      tmux(
        "new-session",
        "-d",
        "-x",
        "150",
        "-y",
        "44",
        "--",
        command,
        "resume",
        "--cloud",
        "--no-alt-screen",
        thread,
      ) === null
    )
      throw unavailable();
    await screen(/Ask Codex to do anything|[·•] \/workspace/);
    keys("/status");
    await wait(350);
    keys("Enter");
    checkOverview(await screen(/>_ Session status[\s\S]*Model:/), expected);
    keys("Right", "Right");
    const session = await screen(
      />_ Session status[\s\S]*^\s*Session:\s+[a-f0-9-]+\s*$/m,
    );
    const tab = session.slice(session.lastIndexOf(">_ Session status"));
    if (tab.match(/^\s*Session:\s+([a-f0-9-]+)\s*$/m)?.[1] !== thread)
      throw Error(
        "Cloud session ID did not match the write check. No job issued.",
      );
  } finally {
    tmux("kill-server");
  }
}
