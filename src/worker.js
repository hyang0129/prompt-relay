import { DurableObject } from "cloudflare:workers";
import helper from "./task.mjs.txt";

const KiB = 1024,
  MiB = 1024 * KiB;
const chunkSize = MiB;
const minute = 60_000;
// The return window from claim. The host prompt states the same figure (host.js).
export const RETURN_MINUTES = 120;
const isHash = (value) => /^[a-f0-9]{64}$/.test(value ?? "");
const encoder = new TextEncoder();
const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};
const json = (value, status = 200) => Response.json(value, { status, headers });
const fail = (status = 403) => json({ error: status }, status);
const binary = { "Content-Type": "application/octet-stream", ...headers };
const equal = (a, b) =>
  isHash(a) &&
  isHash(b) &&
  crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));

async function sha(value) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    typeof value === "string" ? encoder.encode(value) : value,
  );
  return Array.from(new Uint8Array(digest), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}

// Only digests are deployed. Each peer label identifies one job owner across key rotations.
function issuer(digest, env) {
  if (equal(digest, env.ADMIN_SHA256)) return "primary";
  for (const entry of (env.RELAY_PEERS || "").split(",")) {
    const [label, verifier] = entry.split("=");
    if (
      /^[a-z][a-z0-9-]{0,30}$/.test(label) &&
      label !== "primary" &&
      equal(digest, verifier)
    )
      return label;
  }
  return null;
}

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url);
      if (
        url.search ||
        (url.protocol !== "https:" && url.hostname !== "127.0.0.1")
      )
        return fail(400);
      if (req.method === "GET" && url.pathname === "/v1/task.mjs")
        return new Response(helper, {
          headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
        });
      const route = /^\/v1\/jobs\/([a-f0-9]{32})(?:\/(claim|result))?$/.exec(
        url.pathname,
      );
      const method = req.method,
        auth = req.headers.get("Authorization") ?? "";
      const token = /^Bearer ([a-f0-9]{64})$/.exec(auth)?.[1];
      if (!route && url.pathname !== "/v1/health") return fail(404);
      let owner;
      if (route?.[2] === "claim") {
        if (method !== "POST") return fail(405);
      } else if (route?.[2] === "result" && method === "PUT") {
        if (!token) return fail();
      } else {
        owner = token && issuer(await sha(token), env);
        if (!owner) return fail();
        if (!route)
          return method === "GET"
            ? json({ protocol: 1, helper: await sha(helper), owner })
            : fail(405);
        if (
          route[2]
            ? method !== "GET"
            : !["GET", "POST", "DELETE"].includes(method)
        )
          return fail(405);
      }
      const stub = env.JOBS.getByName(route[1]);
      if (route[2] === "claim") {
        const key = req.headers.get("X-Result-Key-SHA256");
        if (!isHash(key) || length(req) !== 64) return fail(400);
        const ticket = await req.text();
        if (!isHash(ticket)) return fail(400);
        return await stub.claim(await sha(ticket), key);
      }
      if (route[2] === "result") {
        if (method === "GET") return await stub.download(owner);
        if (length(req) < 1 || length(req) > 8 * MiB) return fail(413);
        return await stub.submit(await sha(token), req.body, length(req));
      }
      if (method === "GET") return await stub.status(owner);
      if (method === "DELETE") return await stub.cancel(owner);
      const ticketHash = req.headers.get("X-Ticket-SHA256");
      if (!isHash(ticketHash)) return fail(400);
      if (length(req) < 1 || length(req) > 32 * MiB) return fail(413);
      return await stub.issue(ticketHash, req.body, length(req), owner);
    } catch {
      console.error(JSON.stringify({ event: "relay.request_failed" }));
      return fail(500);
    }
  },
};

function length(req) {
  const n = Number(req.headers.get("Content-Length"));
  return Number.isSafeInteger(n) && !req.headers.has("Content-Encoding")
    ? n
    : -1;
}

// The public router authenticates the issuer. Only narrow methods are exposed to the VM.
export class Job extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
  }
  initialize() {
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY, value TEXT)",
    );
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS parts (kind TEXT, num INTEGER, data BLOB, PRIMARY KEY(kind,num))",
    );
  }
  read() {
    if (
      !this.sql
        .exec("SELECT name FROM sqlite_master WHERE name='meta'")
        .toArray().length
    )
      return;
    const row = this.sql.exec("SELECT value FROM meta WHERE id=1").toArray()[0];
    return row && JSON.parse(row.value);
  }
  save(job) {
    this.sql.exec(
      "INSERT OR REPLACE INTO meta VALUES (1, ?)",
      JSON.stringify(job),
    );
  }
  valid(job, state) {
    return job?.state === state && Date.now() < job.until;
  }
  owns(job, owner) {
    return (job?.owner ?? "primary") === owner;
  }
  status(owner) {
    const job = this.read();
    if (!job || job.until <= Date.now()) return fail(410);
    if (!this.owns(job, owner)) return fail();
    return json({ state: job.state, until: job.until, receipt: job.receipt });
  }
  async issue(ticket, source, size, owner) {
    this.initialize();
    if (this.read()) return fail(409);
    const until = Date.now() + 5 * minute;
    this.save({ state: "uploading", until, owner });
    await this.ctx.storage.setAlarm(until);
    let n = 0,
      used = 0,
      total = 0;
    const buffer = new Uint8Array(chunkSize);
    for await (const bytes of source) {
      if (
        (total += bytes.length) > size ||
        !this.valid(this.read(), "uploading")
      )
        return fail(409);
      let at = 0;
      while (at < bytes.length) {
        const take = Math.min(bytes.length - at, chunkSize - used);
        buffer.set(bytes.subarray(at, at + take), used);
        used += take;
        at += take;
        if (used === chunkSize) {
          this.sql.exec(
            "INSERT INTO parts VALUES ('source',?,?)",
            n++,
            buffer.buffer,
          );
          used = 0;
        }
      }
    }
    if (total !== size || !this.valid(this.read(), "uploading"))
      return fail(409);
    if (used)
      this.sql.exec(
        "INSERT INTO parts VALUES ('source',?,?)",
        n++,
        buffer.buffer.slice(0, used),
      );
    this.save({ state: "issued", ticket, until, size, parts: n, owner });
    return this.status(owner);
  }
  claim(ticket, key) {
    const job = this.read();
    if (!this.valid(job, "issued") || !equal(ticket, job.ticket)) return fail();
    // No await between the check and the write. A failed download needs a new job.
    this.save({
      state: "claimed",
      owner: job.owner,
      key,
      until: Date.now() + RETURN_MINUTES * minute,
    });
    return this.stream("source", job.parts);
  }
  stream(kind, count) {
    let index = 0;
    const body = new ReadableStream({
      pull: (controller) => {
        const row = this.sql
          .exec("SELECT data FROM parts WHERE kind=? AND num=?", kind, index++)
          .one();
        controller.enqueue(new Uint8Array(row.data));
        if (index === count) controller.close();
      },
    });
    return new Response(body, { headers: binary });
  }
  async submit(key, stream, size) {
    const allowed = () => {
      const job = this.read();
      return this.valid(job, "claimed") && equal(key, job.key);
    };
    if (!allowed()) return fail();
    if (this.accepting) return fail(409);
    this.accepting = true;
    try {
      // Bound memory to one 8 MiB submission per job. Recheck cancellation after every external wait.
      const bytes = new Uint8Array(size);
      let offset = 0;
      for await (const chunk of stream) {
        if (offset + chunk.length > size) return fail(413);
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== size) return fail(400);
      const receipt = await sha(bytes);
      if (!allowed()) return fail();
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM parts");
        let parts = 0;
        for (let i = 0; i < size; i += chunkSize)
          this.sql.exec(
            "INSERT INTO parts VALUES ('result',?,?)",
            parts++,
            bytes.buffer.slice(i, i + chunkSize),
          );
        this.save({
          state: "submitted",
          owner: this.read().owner,
          receipt,
          parts,
          until: Date.now() + 24 * 60 * minute,
        });
      });
      return json({ receipt });
    } finally {
      this.accepting = false;
    }
  }
  download(owner) {
    const job = this.read();
    if (!this.valid(job, "submitted")) return fail(409);
    if (!this.owns(job, owner)) return fail();
    return this.stream("result", job.parts);
  }
  async cancel(owner) {
    const job = this.read();
    if (!job) return fail(410);
    if (!this.owns(job, owner)) return fail();
    // Invalidate the grant before yielding to cleanup.
    if (this.read()) this.sql.exec("DELETE FROM meta");
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    return json({ state: "deleted" });
  }
  async alarm() {
    const job = this.read();
    if (job && job.until > Date.now())
      await this.ctx.storage.setAlarm(job.until);
    else await this.ctx.storage.deleteAll();
  }
}
