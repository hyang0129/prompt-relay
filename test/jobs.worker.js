import { env, exports as workers } from "cloudflare:workers";
import { runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { it, expect } from "vitest";
import { createHash } from "node:crypto";
const sha = (x) => createHash("sha256").update(x).digest("hex");
const ticket = "b".repeat(64),
  key = "c".repeat(64);
const auth = { Authorization: "Bearer " + "a".repeat(64) };
const call = (path, method = "GET", headers = {}, body) =>
  workers.default.fetch("https://relay.test/v1/" + path, {
    method,
    headers,
    body,
  });
function job() {
  const id = crypto.randomUUID().replaceAll("-", "");
  const path = "jobs/" + id;
  return {
    stub: env.JOBS.getByName(id),
    issue: (body = "bundle") =>
      call(path, "POST", { ...auth, "X-Ticket-SHA256": sha(ticket) }, body),
    claim: (secret = ticket) =>
      call(
        path + "/claim",
        "POST",
        { "X-Result-Key-SHA256": sha(key) },
        secret,
      ),
    submit: (body = "patch", secret = key) =>
      call(
        path + "/result",
        "PUT",
        { Authorization: "Bearer " + secret },
        body,
      ),
    status: () => call(path, "GET", auth),
    cancel: () => call(path, "DELETE", auth),
    download: () => call(path + "/result", "GET", auth),
    path,
  };
}
it("requires issuer auth and serves a credential-free helper", async () => {
  expect((await call("health")).status).toBe(403);
  const code = await (await call("task.mjs")).text();
  expect(code).toContain("source.bundle");
  expect((await (await call("health", "GET", auth)).json()).helper).toBe(
    sha(code),
  );
  const j = job();
  for (const method of ["GET", "POST", "DELETE"])
    expect((await call(j.path, method)).status).toBe(403);
  expect((await call(j.path + "/claim")).status).toBe(405);
  expect((await call(j.path + "/result")).status).toBe(403);
});
it("exports a multi-chunk bundle once, stores one result and returns its digest", async () => {
  const j = job(),
    data = new Uint8Array(2 ** 21 + 123).fill(42);
  data[0] = 10;
  data[data.length - 1] = 51;
  expect((await j.issue(data)).status).toBe(200);
  expect((await j.issue()).status).toBe(409);
  expect((await j.claim("d".repeat(64))).status).toBe(403);
  const res = await j.claim();
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(sha(new Uint8Array(await res.arrayBuffer()))).toBe(sha(data));
  expect((await j.claim()).status).toBe(403);
  expect((await j.submit("wrong", "e".repeat(64))).status).toBe(403);
  expect((await j.submit(new Uint8Array(8 * 1024 ** 2 + 1))).status).toBe(413);
  expect((await (await j.submit(data)).json()).receipt).toBe(sha(data));
  expect(sha(new Uint8Array(await (await j.download()).arrayBuffer()))).toBe(
    sha(data),
  );
  expect((await j.submit()).status).toBe(403);
});
it("serializes competing claims and result writes", async () => {
  const j = job();
  await j.issue();
  const claims = await Promise.all(Array.from({ length: 8 }, () => j.claim()));
  expect(claims.filter((r) => r.ok)).toHaveLength(1);
  const replies = await Promise.all(
    Array.from({ length: 8 }, (_, n) => j.submit("patch " + n)),
  );
  expect(replies.filter((r) => r.ok)).toHaveLength(1);
  expect(
    new TextDecoder().decode(await (await j.download()).arrayBuffer()),
  ).toBe("patch " + replies.findIndex((r) => r.ok));
});
it("isolates jobs and cancels a claimed job", async () => {
  const a = job(),
    b = job();
  await a.issue();
  await b.issue();
  await a.claim();
  expect((await b.submit()).status).toBe(403);
  await a.cancel();
  expect((await a.submit()).status).toBe(403);
  expect((await a.status()).status).toBe(410);
  expect((await b.claim()).ok).toBe(true);
});
it.each(["issued", "claimed", "submitted"])(
  "enforces %s deadline before the alarm and wipes data",
  async (phase) => {
    const j = job();
    await j.issue();
    if (phase !== "issued") await j.claim();
    if (phase === "submitted") await j.submit();
    await runInDurableObject(j.stub, (obj) =>
      obj.save({ ...obj.read(), until: 1 }),
    );
    expect((await j.claim()).ok).toBe(false);
    expect((await j.submit()).ok).toBe(false);
    expect((await j.download()).ok).toBe(false);
    expect(await runDurableObjectAlarm(j.stub)).toBe(true);
    expect(
      await runInDurableObject(j.stub, (obj) => obj.read()),
    ).toBeUndefined();
  },
);

it("isolates issuer authority while maintaining the prompt-only VM contract", async () => {
  const peer = { Authorization: "Bearer " + "e".repeat(64) };
  const j = job();
  const who = await call("health", "GET", peer);
  expect((await who.json()).owner).toBe("other");
  expect(
    (
      await call("health", "GET", {
        Authorization: "Bearer " + sha("e".repeat(64)),
      })
    ).status,
  ).toBe(403);
  const create = await call(
    j.path,
    "POST",
    { ...peer, "X-Ticket-SHA256": sha(ticket) },
    "peer snapshot",
  );
  expect(create.ok).toBe(true);
  expect((await j.status()).status).toBe(403);
  expect((await j.cancel()).status).toBe(403);
  expect((await j.claim()).ok).toBe(true);
  expect((await j.cancel()).status).toBe(403);
  expect((await j.submit()).ok).toBe(true);
  expect((await j.download()).status).toBe(403);
  expect((await call(j.path + "/result", "GET", peer)).ok).toBe(true);
  expect((await call(j.path, "DELETE", peer)).ok).toBe(true);
  const p = job();
  await p.issue();
  expect((await call(p.path, "GET", peer)).status).toBe(403);
  expect((await call(p.path, "DELETE", peer)).status).toBe(403);
});
