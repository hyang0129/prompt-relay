import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { join } from "node:path";
import { project, hash } from "../src/host.js";

export function localServer(key) {
  return new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port: 0,
      workers: [
        {
          name: "relay",
          compatibilityDate: "2026-12-18",
          modulesRoot: join(project, "src"),
          modules: [
            { type: "ESModule", path: join(project, "src/worker.js") },
            { type: "Text", path: join(project, "src/task.mjs.txt") },
          ],
          bindings: { ADMIN_SHA256: hash(key) },
          durableObjects: { JOBS: { className: "Job", useSQLite: true } },
        },
      ],
    }),
  );
}
