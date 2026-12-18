import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export default defineConfig({
  plugins: [
    {
      name: "task-as-text",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/task.mjs.txt"))
          return "export default " + JSON.stringify(readFileSync(id, "utf8"));
      },
    },
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          RELAY_PEERS:
            "other=" +
            createHash("sha256").update("e".repeat(64)).digest("hex"),
          ADMIN_SHA256: createHash("sha256")
            .update("a".repeat(64))
            .digest("hex"),
        },
      },
    }),
  ],
  test: { include: ["test/*.worker.js"] },
});
