# Prompt Relay

[![CI](https://github.com/hyang0129/prompt-relay/actions/workflows/ci.yml/badge.svg)](https://github.com/hyang0129/prompt-relay/actions/workflows/ci.yml)

Give a fresh Codex Cloud task one prompt. It receives a single Git snapshot, works locally and returns one patch. GitHub and Cloudflare credentials stay on your trusted computer. You can turn that computer off while the task runs.

**Try it locally** on Linux or macOS with Git 2.35+, curl and Node 24.14+ or 26 with npm. The pinned Node major is in `.nvmrc`.

```sh
git clone https://github.com/hyang0129/prompt-relay.git
cd prompt-relay
./bootstrap.sh
```

This installs locked dependencies, tests both sides, runs a Wrangler deployment dry run and exercises the generated prompt against a local Worker. No login or cloud deployment is needed. Run `npm run demo` to repeat just the round trip.

**Replacing your computer?** Follow the [replacement guide](REPLACEMENT.md). The only relay-specific value you need to keep for new jobs is the Worker URL.

## First hosted setup

1. Run the local bootstrap above. Sign in to the Cloudflare account that will own the Worker. Enable a workers.dev subdomain if the account doesn't have one.
2. Run the following from the trusted clone. Check the selected account before setup. If multiple accounts are available, set `CLOUDFLARE_ACCOUNT_ID` for the intended account.

```sh
npx wrangler login
npx wrangler whoami
npm run setup
npm run doctor
```

Setup deploys one randomly named Worker with a SQLite-backed Durable Object binding. Save the printed **HTTPS origin**. A second setup checks the existing installation. There is no server to run on your computer, no incoming port to open and no storage bucket to create. Usage may incur Cloudflare charges.

Use a trusted personal machine. The local key and job records are kept under `~/.config/prompt-relay`. Set `PROMPT_RELAY_HOME` to use a different private directory outside source control. The Worker configuration receives a SHA-256 digest of the high-entropy issuer key. The host presents the key to the relay over TLS.

## Install the host launcher

The optional launcher records absolute paths to this trusted checkout, Node, and your chosen Codex CLI and profile. Sign in to the intended Codex Cloud account locally first. Use the appropriate CLI wrapper if a host enforces a network policy. Replace these example paths as needed.

```sh
node scripts/install-host.js --agents --codex "$(command -v codex)" --profile "$HOME/.codex"
~/.local/bin/prompt-relay doctor
```

Run the installer again if paths change. Use `--state PATH` to pin a private relay directory or `--tmp PATH` for scratch space. Without `--codex` and `--profile`, the launcher supports manual prompt handoff. The optional `--agents` flag installs the [skill](skills/prompt-relay/SKILL.md) for Claude and Codex and adds a managed section to their global instructions and the selected profile's AGENTS.md. Check existing overrides and restart agent sessions to pick up changes.

For a second computer, install the same revision there and use the [pairing steps](REPLACEMENT.md#pair-or-replace-a-secondary-host). Only the primary needs a Cloudflare login to manage the relay.

### Require Astra 6.3 with High reasoning

For the already paired secondary host, use the [Homen setup guide](HOMEN.md) to preserve its network wrapper and relay state.

Use a host with `tmux` and a Codex CLI that supports `exec --cloud --effort` and Cloud resume. The following uses a relay-only installation of the tested prerelease. Use the same trusted profile you signed in with. Keep model and reasoning overrides out of that profile when using the Cloud default.

```sh
cli="$HOME/.local/share/prompt-relay/codex-0.180.0-alpha.8"
npm install --prefix "$cli" --no-save --ignore-scripts @openai/codex@0.180.0-alpha.8
node scripts/install-host.js --codex "$cli/node_modules/.bin/codex" \
  --profile "$HOME/.codex" --model gpt-6.3-astra --effort high
~/.local/bin/prompt-relay doctor
```

`--model` requires a match with the model Cloud selects. Passing `-m` to Cloud can create a read-only job ([#1](https://github.com/hyang0129/prompt-relay/issues/1)). The launcher requests the effort separately, defaulting to High when a model is specified. Without a model requirement the existing single-turn flow uses the account defaults without verification.

`doctor` checks local prerequisites. Each verified job uses one extra Cloud turn before uploading the snapshot. The launcher checks a temporary write and digest, then reads the server, model, effort and session ID from Codex’s `/status` in an isolated tmux session. The CLI’s JSON events omit these settings. If the model changes, the workspace fails the check or the status display cannot be verified, the launcher stops before creating the job. The private prompt goes to the same thread via stdin after the terminal closes. This verifies the thread settings at handoff. It cannot attest to backend routing for individual requests.

## Send a job

To send directly to the configured Codex Cloud account, use the installed launcher. This requires a CLI supporting `codex exec --cloud --json`. Check the selected account and review the entire committed tree before sending.

```sh
~/.local/bin/prompt-relay cloud --repo ../my-project \
  --allow src/ --allow test/ --task 'Fix the date formatting bug and add a regression test.' \
  --checks 'Run npm ci and npm test.'
```

The launcher runs the CLI from an empty temporary directory and feeds the prompt via stdin. It suppresses raw events and checks the final reply for the relay receipt. Use the printed job ID to collect on the same host. If the CLI stops early, check job status before retrying. The prompt can still be retained in the Cloud account and the CLI's own records. Use the installed launcher for **all commands** when it sets a custom state directory.

### Manual prompt handoff

From this clone, point the launcher at any trusted local Git checkout. This example lets the VM change two directories and permits an optional draft PR.

```sh
node bin/relay.js issue --repo ../my-project \
  --allow src/ --allow test/ --pr \
  --task 'Fix the date formatting bug and add a regression test.' \
  --checks 'Run npm ci and npm test.'
```

- The private prompt goes to stdout. The job ID, byte count and claim deadline go to stderr. On macOS append `| pbcopy` to send only the prompt to the clipboard. Keep the prompt out of logs, shared clipboards and public issues.
- Paste it once into a fresh Cloud task with shell access, Git, curl, Node 24.14+ or 26 and HTTPS access to this Worker and required package registries. No plugins, repository connection, VM secrets or preinstalled helper are required. Follow the workspace's network and data policies.
- The task verifies the downloaded helper and bundle by SHA-256, clones a single synthetic commit without an upstream remote, stages its edits and submits one binary-capable diff. The SHA-256 receipt identifies the returned patch.
- **Read scope is the entire committed tree.** `--allow` limits changes accepted on return. Use exact file names or directories with trailing slashes. Local edits, untracked files and history stay behind. Use `--ref <commit>` to change the default base of local HEAD, or `--task-file brief.txt` for a longer assignment. Omit `--pr` for patch-only work.

## Receive and review

Replace `JOB_ID` and `RECEIPT` with the printed values.

```sh
node bin/relay.js status JOB_ID
node bin/relay.js collect JOB_ID --wait
```

Collection verifies the receipt, applies the patch to a temporary Git index at the pinned base, and checks the resulting tree against the path policy. It writes Git objects and a private patch file. Your index, worktree and current branch stay unchanged. Review the patch at the reported path and verify its receipt against the task's report. Test returned code in an isolated checkout without credentials.

For an authorized draft PR, configure Git user identity, push access to the project's GitHub origin and a local GitHub CLI login. For HTTPS, `gh auth login` and `gh auth setup-git` can set up Git authentication. Confirm the selected account with `gh auth status`.

```sh
node bin/relay.js pr JOB_ID --sha RECEIPT
```

This creates a commit with the real base as parent, pushes only `prompt-relay/JOB_ID` and opens a draft PR against the repository default branch. A retry can reuse the matching branch. The CLI refuses to replace unrelated work. It does not merge. Check the project's CI permissions before publishing untrusted changes.

Use `node bin/relay.js cancel JOB_ID` to discard remote job state and disable further submissions or publication through the CLI. Already downloaded files, published changes and local records remain.

## Optional staging preview

For a **single, self-contained JavaScript ES module**, pre-create an isolated Worker named `prompt-relay-preview-...` with no production routes, secrets or data bindings. Issue the job with all three flags, for example `--allow worker.mjs --module worker.mjs --preview prompt-relay-preview-sample`. Collect and review it as above. On the trusted host supply `CLOUDFLARE_ACCOUNT_ID` and an expiring `CLOUDFLARE_API_TOKEN` scoped to that one staging Worker with [Editor permission](https://developers.cloudflare.com/workers/authorization/workers/).

```sh
node bin/relay.js preview JOB_ID --sha RECEIPT
```

This [uploads the module](https://developers.cloudflare.com/api/workers/legacy/scripts/methods/update/) to the assigned Worker and replaces its code and configuration with no bindings. The host never imports or builds the returned module. For projects with build steps, Pages, Durable Objects or production bindings, use the patch or draft PR path and your existing release process.

## Limits and development

| Setting                         | Default                                            |
| ------------------------------- | -------------------------------------------------- |
| Claim ticket                    | Five minutes, single use                           |
| Submission                      | two hours from claim, one nonempty patch           |
| Host collection and publication | 24 hours after submission                          |
| Compressed source / patch       | 96 MiB / 8 MiB                                     |
| Unsupported exports             | Submodules, symlinks and detected Git LFS pointers |

The first person to redeem the prompt gets the snapshot. Read the [security and protocol notes](SECURITY.md) before handling private code. If a claim or transfer fails, check the job status first. For a lost download, cancel and issue a fresh job. A task with no changes can report that in chat and discard its key.

- `npm test` runs host and Cloudflare runtime tests.
- `npm run check` adds a deployment dry run and the clean-shell demo.
- `node bin/relay.js --help` lists commands.
- After reviewing an update, run `./bootstrap.sh` and `npm run setup -- --update` to redeploy under the current name and key. Finish pending jobs before changing helper versions. Always use the setup command for deployments so the issuer digest is supplied.
