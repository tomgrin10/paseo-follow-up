import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { until } from "./support/until";

/**
 * A send on a chat line builds the line's inbound side, which reads its saved messages and goes on with them. While the
 * previous worker still holds the lock those are its own, so telegram_send and slack_send wait their turn like every
 * other call: refused, with nothing loaded. The real worker runs here on a folder another process holds.
 */
test("a send while the previous worker holds the lock is refused and starts no inbound work", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  // Only the lock matters: the CLIs, Paseo and both chat services fail at once, and nothing real is ever asked.
  const nowhere = "http://127.0.0.1:9";
  Object.assign(process.env, { PASEO_DAEMON_URL: "ws://127.0.0.1:9/ws", FOLLOW_UP_TELEGRAM_API: nowhere, FOLLOW_UP_SLACK_API: nowhere });
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  // Someone is paired on Telegram, Slack is connected, and each line has a saved inbound file.
  const saved: Record<string, string> = {
    "telegram/token": `${"1".repeat(9)}:${"a".repeat(35)}`,
    "telegram/pairing.json": JSON.stringify({ version: 1, bot: { id: 1, username: "example_bot", key: "k" }, paired: [{ userId: 2, chatId: 2, name: "Alice", at: 1 }], code: null }),
    "telegram/inbound.json": "{}",
    "slack/app-token": ["xapp", "1", "A0EXAMPLE", "1", "a".repeat(32)].join("-"),
    "slack/bot-token": ["xoxb", "1", "1", "a".repeat(24)].join("-"),
    "slack/line.json": JSON.stringify({ version: 1, team: { id: "T0EXAMPLE", name: "Example" }, user: "U0EXAMPLE" }),
    "slack/inbound.json": "{}",
  };
  for (const line of ["telegram", "slack"]) await mkdir(join(host.directory, line), { recursive: true });
  for (const [file, text] of Object.entries(saved)) await writeFile(join(host.directory, file), text);
  const holder = spawn(process.execPath, [join(import.meta.dirname, "fixtures/plugin-process.mjs"), join(host.directory, "worker.lock"), "120000"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { holder.kill("SIGKILL"); }); await once(holder.stdout, "data");

  // Imported only now: they read the data folder's place as they load.
  const [{ default: contribute }, { TelegramInbound }, { SlackInbound }] = await Promise.all([import("../index.server"), import("../server/telegram-inbound"), import("../server/slack-inbound")]);
  const starts = [TelegramInbound, SlackInbound].map(line => t.mock.method(line.prototype as { start(): Promise<void> }, "start", async () => {}));
  const started = () => starts.map(s => s.mock.callCount());
  const { server, handlers } = fakeServer(); const settings = server.registerSettings;
  // The Slack line is off by default; here its switch is on.
  server.registerSettings = definition => { const s = settings(definition); return { ...s, read: async () => { const now = await s.read(); return "enable_inbox" in (now.values as object) ? { ...now, values: { ...now.values as object, enable_slack: true } } : now; } }; };
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async (name: string, input: unknown) => { const h = handlers.get(name) as Registered; return h.run(await h.input.parseAsync(input), { paseo: {} }); };
  const listed = async () => ((await Promise.race([call("follow.list", {}), new Promise(r => setImmediate(() => r({})))])) as { error?: string | null }).error ?? "";
  await until(async () => /previous Follow-up worker/.test(await listed()), "the worker waits for the lock");

  for (const name of ["follow.telegram-send", "follow.slack-send"]) await assert.rejects(call(name, { text: "Hello", key: "one" }), /previous Follow-up worker/, name);
  assert.deepEqual(started(), [0, 0], "no inbound side was built");
  for (const [file, text] of Object.entries(saved)) assert.equal(await readFile(join(host.directory, file), "utf8"), text, `${file} is as the previous worker left it`);

  holder.kill("SIGKILL"); await once(holder, "exit");
  await until(() => started().every(n => n === 1), "both lines go on with their saved work once this worker has the lock", 30_000);
});
