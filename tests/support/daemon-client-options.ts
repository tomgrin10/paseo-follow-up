import { resolve } from "node:path";
import { bundleForNode } from "./node-bundle";

/**
 * The worker's and the update watchdog's daemon client options as plain JavaScript, for tests that run a client in a
 * child process of its own: bundled once, as Follow-up ships them, and loaded by plain Node. Through tsx every child
 * compiled all of server/daemon.ts first, 1.4 to 3.8 s on a busy machine. Paseo's own client stays outside the bundle.
 */
export const bundleClientOptions = () => bundleForNode({ dir: resolve("node_modules/.cache/daemon-clients"), name: "server", stub: "", options: () => ({
  stdin: { contents: `export { workerClientOptions, socketModule, daemonOptions, paseoHome } from "./server/daemon.ts";
    export { jobClientOptions } from "./server/update-watchdog.mjs";`, resolveDir: resolve(".") },
  bundle: true, platform: "node", format: "esm", external: ["@getpaseo/*"], logLevel: "silent",
}) });
