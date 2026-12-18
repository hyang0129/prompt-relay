# Trust and data handling

The trusted host owns publisher access and policy. The relay is trusted with source and returned data. The VM is an untrusted patch author. There is no per-VM attestation. Do not use this workflow for data that cannot be shared with the task environment and Cloudflare account.

## Grant lifecycle

1. The issuer uploads a one-commit [Git bundle](https://git-scm.com/docs/git-bundle) over HTTPS to a random job ID. The relay checks the issuer key against a stored SHA-256 digest. The ticket is a separate random 256-bit value. Only its digest goes into storage.
2. The VM sends the ticket in a POST body and the digest of a new random return key. A SQLite-backed Durable Object serializes claims. It records the key digest and removes the ticket digest before streaming source. GET requests cannot redeem the ticket.
3. The VM can return one patch. A second write, the wrong key, a canceled job or an expired lease is rejected. The winning result replaces stored source. The receipt is the SHA-256 of the submitted bytes.
4. Authenticated host operations poll, collect and cancel. A host-side policy binds any publish action to the approved job, target and reviewed receipt. The relay never receives GitHub or Cloudflare publishing credentials.

Expiry checks run on requests. Alarms remove stored data separately. Data may persist in [Cloudflare recovery history](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) after logical deletion. The VM's files and original prompt can persist in [Cloud task state](https://learn.chatgpt.com/docs/environments/cloud-environments#vm-specifications). The host retains job metadata and collected patches until you remove them.

## Multiple hosts

Each secondary generates its own issuer key. Only its digest is shared with the primary during pairing. Authenticate the digest's origin before pairing. Every paired host can create jobs against the same Cloudflare account and consume its resources. The Worker scopes host operations to the issuing label. Jobs from before pairing support belong to the primary. Labels persist across key changes. A Cloudflare administrator who can redeploy the Worker controls this boundary. Revoking an issuer key does not invalidate previously issued tickets or VM return keys. Cancel jobs separately.

## Boundaries

- Whoever obtains the prompt first can claim the source. Do not put tickets in links, bug reports, terminal recordings, telemetry or shared channels. A link preview cannot spend the ticket. Cancellation cannot retract already downloaded material.
- The snapshot includes **all committed files at the selected base**. The filename and text checks only catch common mistakes. Review tracked content independently. Use a separate sanitized repository when narrower read access is needed. Never send a developer home directory, credential files or service keys.
- Any code in the task VM may be able to read its return key. It confers submission rights for one job. Treat the output as untrusted even after a valid digest match. The helper saves the key outside the checkout, deletes it after success and supports `node task.mjs forget` after abandonment.
- The host checks resulting paths, file modes, sensitive filenames and common automation files. Those checks cannot establish that a code change is safe. Review source and test with credentials removed before publishing. [GitHub workflows](https://docs.github.com/en/actions/reference/security/secure-use) may run on branch push or PR creation. Protect deployment environments and disable privileged triggers for untrusted branches.
- A staging upload runs arbitrary code on the staging Worker. Use a disposable Worker isolated from production. Never attach production secrets, storage, privileged network access or custom domains.
- Deploy on an account you control. For public endpoints, configure appropriate Cloudflare rate limits and billing alerts. Use normal TLS verification. HTTP is supported only on IPv4 loopback for the local demo.

If you suspect prompt disclosure, cancel the job and inspect its state. For issuer compromise, use the replacement procedure and review provider sessions. Avoid posting private source, prompts, patches or credentials in public issues.
