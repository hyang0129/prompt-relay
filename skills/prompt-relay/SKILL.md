---
name: prompt-relay
description: Use for an authorized personal Codex Cloud handoff through Prompt Relay, collecting or reviewing a returned patch, or pairing a replacement host. Covers prompt-only VMs without GitHub or Cloudflare plugins.
---

# Prompt Relay

Use the issuing computer for the entire host workflow. Keep employer projects and credentials separate. Use this only when the user authorized sending the project's contents to the configured Cloud account and relay.

1. Read repository instructions, confirm the target repository and base commit, and run `~/.local/bin/prompt-relay doctor`. The installed launcher selects the local relay state and Cloud profile. Check its configuration before sending private code. If missing, follow the [installation and pairing guide](https://github.com/hyang0129/prompt-relay#install-the-host-launcher).
2. Check the tracked files at that base. The VM and relay receive **the entire committed tree**. Uncommitted work and history stay local. Use a sanitized checkout if necessary. `--allow` only constrains returned paths. Use exact paths or directories with a trailing slash.
3. Read any private issue on the host with the intended GitHub identity. Write a self-contained brief with acceptance criteria and checks. Leave out credentials. Use a private file outside the repository for sensitive details.
4. Send one job. Adjust paths and flags to the task. If `doctor` reports a model requirement, the launcher checks workspace writes and verifies the Cloud model and effort before issuing a job. If this fails, keep the requirement in place and report the failure. The check uses a separate turn in the same fresh Cloud thread.

```sh
relay="$HOME/.local/bin/prompt-relay"
"$relay" cloud --repo /path/to/repo --ref HEAD \
  --allow src/ --allow test/ --task-file /path/to/brief.txt \
  --checks 'Run the project tests and report the results.'
```

The launcher passes the private prompt to Codex Cloud via stdin. The VM uses shell tools without plugins or provider logins. Never log or display `issue` output, the ticket, raw Cloud events, or private state. For a manual prompt handoff use a private channel approved by the user. Claim within five minutes. Return one patch within two hours of claim.

5. Save the job ID and returned receipt. If interrupted, run `"$relay" status ID` before retrying. Run `"$relay" collect ID --wait` within 24 hours of submission. Compare the full SHA-256 with the task's receipt. Collection validates paths and base without editing the working tree. Review the patch and run tests in an isolated checkout without credentials. Stop on any mismatch.
6. The default is patch only. For a user-authorized draft PR, include `--pr` at issue time, verify the destination and GitHub identity, then run `"$relay" pr ID --sha RECEIPT` after review. A staging [preview](https://github.com/hyang0129/prompt-relay#optional-staging-preview) needs a preassigned isolated Worker and separate authorization. Never give the VM provider credentials. Do not merge or deploy as part of collection.
7. Run `"$relay" cancel ID` when finished or to abandon a job. Cancellation removes remote state and prevents subsequent publication through the launcher. Local patches remain.

For a replacement secondary machine, use `enroll` there and `setup --pair` on the primary. Reserve `setup --replace` for replacing the primary. Follow the [replacement guide](https://github.com/hyang0129/prompt-relay/blob/main/REPLACEMENT.md).

<!-- installed by prompt-relay -->
