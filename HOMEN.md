# Update Homen for Astra 6.3 High

Run this on the **already paired** secondary host after the change lands on `main`. It keeps the current issuer key, network wrapper and second Codex account. No enrollment, pairing, Worker deployment or Cloudflare login is needed. For a replacement machine, follow the [pairing guide](REPLACEMENT.md#pair-or-replace-a-secondary-host) first.

## Check the host and update the checkout

Use a Bash session on Homen with Git, Node 26, npm, curl and tmux. Finish any active jobs first. The commands assume the existing work volume and launcher layout. Stop if the mount, host label or account differs. Run all blocks in the same shell.

```bash
set -eu
umask 077
export PATH="$HOME/.local/bin:$PATH"
work="/work/$USER"
cd "$work/prompt-relay"
test "$(df -P . | awk 'END {print $NF}')" = /work
export TMPDIR="$work/tmp" npm_config_cache="$work/.cache/npm"
mkdir -p "$TMPDIR" "$npm_config_cache"
profile="$HOME/.codex-t3/second"
state="$work/.state/prompt-relay"
relay="$HOME/.local/bin/prompt-relay"
test -f "$state/config.json"
tmux -V
"$relay" doctor
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
git pull --ff-only origin main
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
./bootstrap.sh
```

The first `doctor` should show `(homen)`. If it reports a helper mismatch, compare the checkout and the primary's revision before continuing. The bootstrap runs a local Worker dry run and demo.

## Keep the network wrapper and install the verified launcher

The existing `codex-2` wrapper selects an older CLI. Install the tested prerelease separately. The following creates a private copy of the wrapper, changing only its Codex executable. It stops if the original wrapper has changed shape. Keep all wrapper files outside the repository. Never print their contents.

```bash
version=0.180.0-alpha.8
cli="$HOME/.local/share/prompt-relay/codex-$version"
npm install --prefix "$cli" --no-save --ignore-scripts "@openai/codex@$version"
wrapped="$cli/codex-2-relay"
node --input-type=module - "$HOME/.local/bin/codex-2" "$wrapped" <<'JS'
import { readFileSync, writeFileSync, renameSync } from "node:fs";
const [source, output] = process.argv.slice(2);
const wrapper = readFileSync(source, "utf8");
const original = '"$HOME/.local/bin/codex"';
const replacement = '"$(dirname "$0")/node_modules/.bin/codex"';
if (wrapper.split(original).length !== 2 || !wrapper.includes(original + ' "$@"'))
  throw Error("Review the installed codex-2 wrapper before updating.");
const temp = output + "." + process.pid;
writeFileSync(temp, wrapper.replace(original, replacement), { mode: 0o700, flag: "wx" });
renameSync(temp, output);
JS
CODEX_HOME="$profile" "$wrapped" --version
CODEX_HOME="$profile" "$wrapped" login status
CODEX_HOME="$profile" "$wrapped" exec --help | grep -F -- '--effort'
node scripts/install-host.js --agents --codex "$wrapped" --profile "$profile" \
  --state "$state" --tmp "$TMPDIR" --model gpt-6.3-astra --effort high
"$relay" doctor
```

Confirm the same Worker and `(homen)` label, plus `Cloud requires gpt-6.3-astra (high)`. Restart agent sessions to load the updated skill. If the network wrapper changes, regenerate its private copy before the next job.

## Verify the first job

`doctor` checks local requirements. A real `cloud` run tests workspace writes and reads Cloud's model, effort and session ID before uploading anything from the repository. Keep model and effort overrides out of the selected profile. The launcher requests High and checks the selected model without passing `-m`. If Cloud chooses another model or status is unavailable, the job stops before upload.

For an authorized smoke test, use a disposable repository with one committed text file. Follow [Send a job](README.md#send-a-job) with only that file allowed. Expect the verification message before the job ID. Run `"$relay" collect JOB_ID --wait` on Homen, compare its full SHA-256 to the returned receipt, review the patch, then run `"$relay" cancel JOB_ID`. If a run stops after printing a job ID, check `"$relay" status JOB_ID` before retrying. Keep the model requirement enabled when troubleshooting.
