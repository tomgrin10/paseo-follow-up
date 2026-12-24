// The chat lines with a real Assistant and a real agent (everything-goes-to-the-assistant, docs/testing.md): an isolated
// Paseo whose Slack and Telegram are the tests' local fakes. On each line the developer writes, the Assistant answers, a
// workspace's agent then writes there itself, and the developer replies to it. The reply must reach the Assistant with the
// thread and what the agent said, and the Assistant must pass it on to that agent. Nothing here reaches the real Slack or
// Telegram, and every name, id and token is invented.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-lines.mjs [--pack <tgz>] [--model sonnet]
//     [--only slack|telegram] --out <dir>
import assert from "node:assert/strict";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "./harness.mjs";
import { arg, client, daemon, home, idle, items, log, pluginId, refresh, report, root, runChecks, turn } from "./agent-check-harness.mjs";
import { dmEvent, fakeSlack } from "../tests/support/fake-slack.ts";
import { fakeTelegram } from "../tests/support/fake-telegram.ts";

const model = arg("--model", "sonnet"), only = arg("--only", null);
const slack = await fakeSlack(), telegram = await fakeTelegram();
const call = (method, input) => client.invokePluginRpc(pluginId, method, input);
const QUESTION = { slack: "Which format should the acme export use, CSV or JSON?", telegram: "Which banner should the acme export page show, wide or tall?" };
const REPLY = { slack: "CSV, and gzip it", telegram: "the wide one, on a grey background" };
const DANA = { id: 7001, is_bot: false, first_name: "Dana" };

/** Every prompt an agent got, whoever sent it. */
const promptOf = i => i.type === "user_message" ? i.text : i.type === "tool_call" && i.name === "agent_message" ? i.agentMessage?.text ?? i.detail?.text : null;
const prompts = async id => (await refresh(id), items(id).map(promptOf).filter(Boolean));

let messageId = 100;
const LINES = {
  slack: {
    async connect() {
      await call("follow.set-feature", { id: "slack", on: true });
      for (const [box, text] of [["app", slack.appToken], ["bot", slack.botToken]]) { const { paste } = await call("follow.slack-token", { box, text }); assert.ok(paste.ok, `${box} token: ${paste.problem}`); }
      const code = await waitUntil("slack: a code", async () => (await call("follow.slack-status", {})).code?.code, { baseMs: 60_000 });
      slack.push("events_api", dmEvent(code));
      await waitUntil("slack: paired", async () => (await call("follow.slack-status", {})).user, { baseMs: 60_000 });
    },
    /** Writes as the developer; `to`: the message it replies to. Returns what a reply hangs on. */
    write(text, to) { const ts = `${1_700_000_500 + messageId++}.000100`; slack.push("events_api", dmEvent(text, { ts, ...(to ? { thread_ts: to } : {}) })); return ts; },
    said: () => slack.posts().map(p => ({ id: p.body.thread_ts ?? null, text: String(p.body.text ?? "") + JSON.stringify(p.body.blocks ?? "") })),
    send: (text, thread) => `Run Follow-up's slack_send action once (run_action) with key "format-1", thread "${thread}" and this exact text: ${text} Then end your turn.`,
  },
  telegram: {
    async connect() {
      const dir = join(home, "secrets", "s"), file = join(dir, "TELEGRAM_BOT_TOKEN");
      await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(file, telegram.token, { mode: 0o600 }); await chmod(file, 0o600);
      await call("follow.telegram-act", { action: "connect", secret_file: file });
      const { pairing } = await call("follow.telegram-act", { action: "pair" });
      this.write(pairing.code);
      await waitUntil("telegram: paired", async () => (await call("follow.telegram-status", {})).paired.length === 1, { baseMs: 60_000 });
    },
    write(text, to) { const id = messageId++; telegram.push({ message: { message_id: id, date: 1_700_000_000, chat: { id: DANA.id, type: "private" }, from: DANA, text, ...(to ? { reply_to_message: { message_id: to, date: 1_700_000_000, chat: { id: DANA.id, type: "private" } } } : {}) } }); return id; },
    said: () => telegram.sent.map(m => ({ id: m.message_id, text: m.text })),
    send: text => `Run Follow-up's telegram_send action once (run_action) with key "banner-1" and this exact text: ${text} Then end your turn.`,
  },
};

async function runLine(name, agentId) {
  const line = LINES[name];
  await line.connect();
  const before = line.said().length;
  const asked = line.write(`Good morning. Is the ${name} line working? Answer here in one short line.`);
  await waitUntil(`${name}: the Assistant answers`, () => line.said().slice(before).length > 0, { baseMs: 240_000 });
  const assistantId = (await call("follow.overseer-status", {})).agentId;
  await idle(assistantId, `${name}: the Assistant`);
  const answer = line.said()[before];

  // The agent writes on the line itself: Slack's into the Assistant's thread, where a reply used to go to the agent alone.
  await turn(agentId, line.send(QUESTION[name], asked), `${name}: the agent writes`);
  const post = await waitUntil(`${name}: the agent's message`, () => line.said().find(m => m.text.includes(QUESTION[name])), { baseMs: 60_000 });
  const had = (await prompts(assistantId)).length, agentHad = (await prompts(agentId)).length;
  line.write(REPLY[name], name === "slack" ? asked : post.id);
  const got = await waitUntil(`${name}: the reply reaches the Assistant`, async () => (await prompts(assistantId)).slice(had).find(t => t.includes(REPLY[name])), { baseMs: 120_000 });
  const passed = await waitUntil(`${name}: the Assistant passes it on`, async () => (await prompts(agentId)).slice(agentHad).find(t => /csv|wide/i.test(t)), { baseMs: 240_000 });
  await idle(assistantId, `${name}: the Assistant ends`); await idle(agentId, `${name}: the agent ends`);
  const r = { answer, thread: name === "slack" ? { asked, post: post.id } : null, assistantGot: got, agentGot: passed, said: line.said().slice(before).map(m => m.text.slice(0, 300)) };
  log("line", { name, ...r });
  assert.ok(got.includes("[thread] ") && got.includes(agentId) && got.includes(QUESTION[name]), `${name}: the reply came without what it answers: ${got}`);
  if (name === "slack") { assert.equal(answer.id, asked, "slack: answered in the thread it was asked in"); assert.equal(post.id, asked, "slack: the agent's message in the thread it named"); assert.ok(got.includes(`Slack thread ${asked}`)); }
  return r;
}

await runChecks(async provider => {
  const cwd = join(root, "projects", "acme-export"); await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme export\n\nThe export page and its importer.\n");
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: "Acme export" });
  const agent = await client.createAgent({ provider, model, modeId: "bypassPermissions", cwd, workspaceId: workspace.id, title: "Export agent" });
  await call("follow.refresh", {}).catch(() => {});
  await waitUntil("the workspace is followed", () => call("follow.activate", { workspaceId: workspace.id }).then(() => true, () => false), { baseMs: 60_000 });
  report.providers[provider] = {};
  for (const name of Object.keys(LINES)) if (!only || only === name) report.providers[provider][name] = await runLine(name, agent.id);
}, {
  note: "This is an isolated synthetic test.",
  env: { FOLLOW_UP_SLACK_API: slack.base, FOLLOW_UP_TELEGRAM_API: telegram.base, FOLLOW_UP_OVERSEER_PROVIDER: `claude/${model}` },
  finish: () => log("DONE", {}),
});
