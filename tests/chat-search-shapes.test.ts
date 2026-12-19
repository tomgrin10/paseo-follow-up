import test from "node:test";
import assert from "node:assert/strict";
import { chatJsonMessages, chatSearchArgs, matchServers, parseReadTools } from "../shared/brief-sources";
import { parseConversation } from "../shared/compass";
import { liveRankSources, parseSlackSearch } from "../server/ranker";
import { SourceDirectory } from "../server/source-tools";
import { AiJobs } from "../server/ai-jobs";

// A chat search has two shapes (#980): a `filters` string beside keywords, and Slack's own server's single `query`
// (its modifiers inside) with `channel_types` and no `filters`. The chat recipe matches either; every search is built
// from the matched tool's schema (chatSearchArgs); one JSON reader parses both readers' replies (chatJsonMessages).
// Every server, id, name and message here is invented.

const SERVER = "example-slack";
const SELF = "U000SELF00";
const str = { type: "string" };
const tool = (name: string, props: Record<string, object>, required: string[] = []) => ({
  server_name: SERVER, name, description: name.replace(/_/g, " "), annotations: { readOnlyHint: true },
  schema: { type: "object", properties: props, required }, approval_status: "approved", tier: "read",
});
/** The read tools Slack's own server lists, by the shape its schema takes (no `filters` on the search). */
const OFFICIAL = [
  tool("slack_search_public", { query: str, after: str, before: str, content_types: str, limit: { type: "integer" }, sort: str, sort_dir: str, response_format: str, include_context: { type: "boolean" } }, ["query"]),
  tool("slack_search_public_and_private", { query: str, after: str, before: str, channel_types: str, content_types: str, limit: { type: "integer" }, sort: str, sort_dir: str, response_format: str, include_context: { type: "boolean" } }, ["query"]),
  tool("slack_search_channels", { query: str, channel_types: str, limit: { type: "integer" } }, ["query"]),
  tool("slack_search_users", { query: str, limit: { type: "integer" } }, ["query"]),
  tool("slack_read_channel", { channel_id: str, oldest: str, latest: str, limit: { type: "integer" }, cursor: str }, ["channel_id"]),
  tool("slack_read_thread", { channel_id: str, message_ts: str, limit: { type: "integer" } }, ["channel_id", "message_ts"]),
];
/** A JSON reply in the search API's shape (`results.messages`): two people, the developer, a bot. */
const REPLY = JSON.stringify({ ok: true, results: { messages: [
  { author_name: "Dana Example", author_user_id: "U000DANA00", channel_id: "D000DANA00", channel_name: "DM with Dana Example", message_ts: "1764000000.000100", content: "Can you look at EX-1 today?", permalink: "https://example-team.slack.com/archives/D000DANA00/p1764000000000100", is_author_bot: false },
  { author_name: "Lee Example", author_user_id: "U000LEE000", channel_id: "C000PROJ00", channel_name: "proj-example", message_ts: "1764003600.000200", content: `<@${SELF}> the example rollout waits on you`, permalink: "https://example-team.slack.com/archives/C000PROJ00/p1764003600000200" },
  { author_name: "Me Example", author_user_id: SELF, channel_id: "D000DANA00", channel_name: "DM with Dana Example", message_ts: "1764003700.000300", content: "on it" },
  { author_name: "GitHub", author_user_id: "B000BOT000", channel_name: "proj-example", message_ts: "1764003800.000400", content: "example/app#1 merged" },
] }, response_metadata: { next_cursor: "" } });

test("the chat recipe matches Slack's own server: its search takes query and channel_types, no filters", () => {
  const m = matchServers(parseReadTools(JSON.stringify(OFFICIAL))).find(x => x.server === SERVER);
  assert.equal(m?.recipe, "chat");
  assert.equal(m?.roles.messages, "slack_search_public_and_private", "the search that reaches DMs and private channels wins");
  assert.equal(m?.roles.thread, "slack_read_thread");
  assert.equal(m?.roles.history, "slack_read_channel");
});

test("chatSearchArgs: the same search in either shape, chosen by the tool's inputs", () => {
  const filters = ["keywords", "filters", "natural_language_query", "limit"];
  const query = ["query", "after", "before", "channel_types", "limit"];
  assert.deepEqual(chatSearchArgs(filters, { dm: true, after: "2026-11-23" }), { query: "", natural_language_query: "", filters: "is:dm after:2026-11-23" });
  assert.deepEqual(chatSearchArgs(filters, { mention: SELF, after: "2026-11-23" }), { keywords: [`<@${SELF}>`], query: "", natural_language_query: "", filters: "after:2026-11-23" });
  assert.deepEqual(chatSearchArgs(query, { dm: true, after: "2026-11-23" }), { query: "after:2026-11-23", channel_types: "im,mpim" });
  assert.deepEqual(chatSearchArgs(query, { mention: SELF, after: "2026-11-23" }), { query: `<@${SELF}> after:2026-11-23` });
  assert.deepEqual(chatSearchArgs(query, { in: "<#C000PROJ00>", after: "2026-11-23", before: "2026-11-25" }), { query: "in:<#C000PROJ00> after:2026-11-23 before:2026-11-25" });
  assert.deepEqual(chatSearchArgs(filters, { in: "<@U000DANA00>", after: "2026-11-23", before: "2026-11-25" }).filters, "in:<@U000DANA00> after:2026-11-23 before:2026-11-25");
});

test("the ranker on Slack's own server: DMs by channel_types, mentions in the query, never a filters input; its JSON reply parses", async () => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const run = async (_c: string, args: string[]) => {
    if (args[0] === "tools" && args[1] === "list") return JSON.stringify(OFFICIAL);
    if (args[0] === "upstream" && args[1] === "list") return "[]";
    const name = args.find(a => a.startsWith("--tool-name="))!.slice(12);
    calls.push({ tool: name.slice(name.indexOf(":") + 1), args: JSON.parse(args.find(a => a.startsWith("--json_args="))!.slice(12)) });
    return `banner\n${JSON.stringify({ content: [{ type: "text", text: REPLY }], isError: false })}`;
  };
  const rank = liveRankSources(new AiJobs(), { tools: new SourceDirectory(run), slackUser: SELF, slackSelf: SELF, gate: async () => ({ on: true }) });
  const got = await rank.slack(Date.parse("2026-11-23T00:00:00Z"));
  assert.deepEqual(calls.map(c => c.tool), ["slack_search_public_and_private", "slack_search_public_and_private"]);
  const [dms, mentions] = calls.map(c => c.args);
  assert.equal(dms.query, "after:2026-11-23");
  assert.equal(dms.channel_types, "im,mpim");
  assert.equal(mentions.query, `<@${SELF}> after:2026-11-23`);
  assert.equal(mentions.channel_types, undefined);
  for (const a of [dms, mentions]) {
    assert.ok(!("filters" in a) && !("keywords" in a) && !("natural_language_query" in a), "only inputs the tool takes");
    assert.equal(a.response_format, "concise");
  }
  // The same two people from both searches, once each; the developer's own message and the bot dropped.
  assert.deepEqual(got.map(m => [m.where, m.who, m.text, m.at, m.url]), [
    ["DM with Dana Example", "Dana Example", "Can you look at EX-1 today?", "2025-11-24 16:00:00 UTC", "https://example-team.slack.com/archives/D000DANA00/p1764000000000100"],
    ["proj-example", "Lee Example", `<@${SELF}> the example rollout waits on you`, "2025-11-24 17:00:00 UTC", "https://example-team.slack.com/archives/C000PROJ00/p1764003600000200"],
  ]);
});

test("one JSON reader: the search API's results.messages and a history's messages read the same in the ranker and Compass", () => {
  assert.equal(chatJsonMessages("1. DM with Dana - Dana: hi 2026-11-24 08:00:00 UTC"), null, "the concise text form isn't JSON");
  assert.equal(chatJsonMessages(JSON.stringify({ results: "1. text form inside JSON" })), null);
  const msgs = chatJsonMessages(REPLY)!;
  assert.deepEqual(msgs.map(m => [m.ts, m.user, m.name]), [["1764000000.000100", "U000DANA00", "Dana Example"], ["1764003600.000200", "U000LEE000", "Lee Example"], ["1764003700.000300", SELF, "Me Example"], ["1764003800.000400", "B000BOT000", "GitHub"]]);
  // A history read's own shape (ts, user, text) still reads.
  const history = JSON.stringify({ messages: [{ ts: "1764000000.000100", user: "U000DANA00", real_name: "Dana Example", text: "morning", reply_count: 2 }] });
  assert.deepEqual(parseConversation(history), [{ id: "1764000000.000100", by: { id: "U000DANA00", name: "Dana Example" }, at: "2025-11-24T16:00:00.000Z", text: "morning", link: null, replies: 2 }]);
  // Compass's slow path reads a conversation through the search: the search API's shape reads there too.
  const conv = parseConversation(REPLY);
  assert.deepEqual(conv.map(m => [m.by.id, m.text, m.link]).slice(0, 2), [
    ["U000DANA00", "Can you look at EX-1 today?", "https://example-team.slack.com/archives/D000DANA00/p1764000000000100"],
    ["U000LEE000", `<@${SELF}> the example rollout waits on you`, "https://example-team.slack.com/archives/C000PROJ00/p1764003600000200"],
  ]);
  // The concise text form is unchanged.
  assert.deepEqual(parseSlackSearch("1. DM with Dana Example, Me Example - Dana Example: hi there 2026-11-24 08:00:00 UTC", SELF).map(m => [m.who, m.text]), [["Dana Example", "hi there"]]);
});
