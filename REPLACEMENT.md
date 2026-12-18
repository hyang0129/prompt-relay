# Move Prompt Relay to a new computer

Keep the **workers.dev URL** printed by `npm run doctor` with your infrastructure notes. It is safe to record the URL alone. Keep provider credentials and the private relay directory out of the public repository.

## Before retiring the old host

1. Collect or cancel open jobs. Save any patches you want to keep. Publish reviewed changes through the normal project workflow.
2. Record the current Worker URL and Cloudflare account. Save the Git remote URLs for your projects.
3. If you must resume an existing job, transfer just its private `JOB_ID.json` record to the new host over a trusted channel. These records include the private task description and policy. They can authorize publication after collection. Protect their integrity and confidentiality. The default directory is `~/.config/prompt-relay`.

## Set up the new host

Install Git, curl and Node 24.14+ or 26 with npm on Linux or macOS. Install GitHub CLI if you use draft PRs.

```sh
git clone https://github.com/hyang0129/prompt-relay.git
cd prompt-relay
./bootstrap.sh
npx wrangler login
npx wrangler whoami
```

Confirm the original account. Use the exact original URL with no trailing slash. Replace the example below.

```sh
npm run setup -- --replace https://prompt-relay-0123456789ab.example.workers.dev
npm run doctor
```

Replacement redeploys the same Worker with a **new issuer key**. The old issuer loses access after rollout. No old shell profile, login cache, SSH key, service, private path or relay key needs to be copied. An existing VM's return key remains valid for its original job until cancellation or expiry. If credentials were already provisioned on the new host, `./bootstrap.sh --deploy --replace URL` combines installation, checks and replacement.

For each target repository, clone it to any convenient path and reauthenticate GitHub locally if needed. Verify Git identity and push access. Reissue any optional Cloudflare preview token for its dedicated staging Worker. For new jobs, use `--repo` with the new checkout path. For a transferred job record, put it in the new private state directory with mode 0600, then use `node bin/relay.js collect JOB_ID --repo /new/checkout` before its deadline. The original base commit must be present.

Once verified, revoke obsolete provider sessions and remove unneeded local state from the old machine. Rotating the relay key does not revoke unrelated GitHub or Cloudflare sessions.

## Recovery

- **No old URL** — Look in Cloudflare Workers for the original `prompt-relay-...` Worker. To start independently, run `npm run setup` on a fresh host to provision a different one and retire the old Worker separately.
- **Interrupted deployment** — The private directory contains `pending.json` to let the exact same setup command retry with the same key and name. Preserve it until setup succeeds. Confirm the account and network before retrying.
- **Already configured on this host** — Use `npm run doctor` to check it. The replacement command refuses to overwrite local state. To use a separate instance, set `PROMPT_RELAY_HOME` to a new, dedicated private directory and keep that selection for subsequent commands.
- **Helper mismatch** — Check out the matching release or use `npm run setup -- --update` from a verified checkout. Never skip the checksum check.
