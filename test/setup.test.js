import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  statSync,
  readFileSync,
  rmSync,
  cpSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { project, hash } from "../src/host.js";

test("a new host replaces the issuer key using only the relay URL, preserving idempotent setup", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "relay-restore-"));
  const oldFetch = globalThis.fetch;
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
    globalThis.fetch = oldFetch;
  });
  let previous;
  for (const host of ["old", "replacement"]) {
    const checkout = join(root, host),
      home = join(checkout, "config");
    process.env.PROMPT_RELAY_HOME = home;
    mkdirSync(join(checkout, "node_modules/.bin"), { recursive: true });
    cpSync(join(project, "src"), join(checkout, "src"), { recursive: true });
    writeFileSync(
      join(checkout, "node_modules/.bin/wrangler"),
      [
        "#!/bin/sh",
        "set -eu",
        'echo "$@" >> calls',
        'echo "https://$3.example.workers.dev"',
      ].join("\n"),
      { mode: 0o755 },
    );
    const { setup, readConfig } = await import(
      "file://" + join(checkout, "src/host.js")
    );
    globalThis.fetch = async (url, opts) => {
      const calls = readFileSync(join(checkout, "calls"), "utf8");
      assert(
        calls.includes(
          "ADMIN_SHA256:" + hash(opts.headers.Authorization.slice(7)),
        ),
      );
      assert(!calls.includes(opts.headers.Authorization.slice(7)));
      assert(url.endsWith("/v1/health"));
      return Response.json({
        protocol: 1,
        helper: hash(readFileSync(join(project, "src/task.mjs.txt"))),
      });
    };
    await setup(previous ? { replace: previous.url } : {});
    const cfg = readConfig();
    if (previous) {
      assert.equal(previous.url, cfg.url);
      assert.notEqual(previous.key, cfg.key);
    }
    previous = cfg;
    assert.equal(statSync(join(home, "config.json")).mode & 0o777, 0o600);
    await setup({});
    assert.equal(
      readFileSync(join(checkout, "calls"), "utf8").trim().split("\n").length,
      1,
    );
    await assert.rejects(setup({ replace: cfg.url }), /fresh/);
    if (host === "replacement") {
      await assert.rejects(
        setup({ pair: "primary=" + hash("demo") }),
        /Invalid peer/,
      );
      await assert.rejects(setup({ pair: "other=invalid" }), /SHA256/);
      await setup({ pair: "other=" + hash("demo") });
      await setup({ update: true });
      assert.deepEqual(readConfig().peers, { other: hash("demo") });
      assert.equal(readConfig().key, cfg.key);
      await setup({ pair: "other=" + hash("new") });
      assert.deepEqual(readConfig().peers, { other: hash("new") });
      await setup({ unpair: "other" });
      assert.deepEqual(readConfig().peers, {});
    }
  }
});

test("enrollment never discloses or overwrites a host key", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pair-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.PROMPT_RELAY_HOME = join(dir, "state");
  const { enroll, readConfig, setup } =
    await import("../src/host.js?pair-test");
  const url = "https://prompt-relay-0123456789ab.example.workers.dev";
  assert.throws(() => enroll("https://example.invalid"), /origin/);
  const digest = enroll(url);
  assert.equal(digest, hash(readConfig().key));
  assert.notEqual(digest, readConfig().key);
  assert.equal(enroll(url), digest);
  assert.throws(() => enroll(url.replace("example", "another")), /differs/);
  await assert.rejects(setup({ update: true }), /primary host/);
});
