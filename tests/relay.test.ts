// The Assistant's relay contract (shared/relay.ts, invariant `a-relay-carries-its-id-and-how-to-answer`): a request
// the Assistant relays carries its id and the call that answers it, and remembers where it was asked, so the answer can
// go back there. All strings invented.
import test from "node:test";
import assert from "node:assert/strict";
import { parseRelay, relayCarriesId, relayPrompt, RELAY_REPLY_TOOL } from "../shared/relay";
import { channelInput, channelOf } from "../shared/channel";
import { messageSender } from "../shared/message-sender";
import { isForwarded } from "../shared/overseer";
import { capturedAnswer } from "../shared/your-questions";

test("a relay names its request id and exactly how to answer it, and reads back the same", () => {
  const onPhone = relayPrompt({ id: "ctx-0badc0de", ask: "Is the invoice export ready to ship? ", origin: { channel: "telegram" } });
  assert.match(onPhone, /^From the developer via the Assistant: Is the invoice export ready to ship\?\n\n/);
  assert.match(onPhone, new RegExp(`${RELAY_REPLY_TOOL} \\{requestId: "ctx-0badc0de", text\\}`));
  assert.match(onPhone, /the Assistant reads it and tells the developer/);
  assert.match(onPhone, /open it with ask_question, and they answer it on Telegram\./);
  assert.deepEqual(parseRelay(onPhone), { requestId: "ctx-0badc0de", origin: { channel: "telegram" } });
  assert.equal(relayCarriesId(onPhone, "ctx-0badc0de"), true);
  assert.equal(relayCarriesId(onPhone, "ctx-0badc0d"), false, "a shorter id never matches inside a longer one");

  const inPaseo = relayPrompt({ id: "ctx-5eed1e55", ask: "Why did the nightly sync stall?", origin: null });
  assert.deepEqual(parseRelay(inPaseo), { requestId: "ctx-5eed1e55", origin: null });
  assert.doesNotMatch(inPaseo, /Telegram/);
  assert.match(inPaseo, /the Assistant reads it and tells the developer/);
  assert.match(inPaseo, /open it with ask_question and say so in context_reply\./);
});

test("a relay is still a forward: every reader that knows the prefix reads the developer's words", () => {
  const text = relayPrompt({ id: "ctx-feedf00d", ask: "Rename the flag to enable_retries.", origin: { channel: "telegram" } });
  assert.equal(isForwarded(text), true);
  assert.equal(messageSender(text).kind, "overseer-forward");
});

test("a plain forward or any other message is no relay", () => {
  assert.equal(parseRelay("From the developer via the Assistant: use option B"), null);
  assert.equal(parseRelay("Request ctx-12345678 · whatever"), null, "the line must carry the call with the same id");
  assert.equal(parseRelay('Request ctx-12345678, asked on Pigeon · answer with context_reply {requestId: "ctx-12345678", text}'), null, "an unknown channel");
});

test("the turn-end capture finds a relay by its id, so an answer typed only in chat still settles the request", () => {
  const relay = relayPrompt({ id: "ctx-a11ce0ff", ask: "Are the migration checks green?", origin: { channel: "telegram" } });
  const items = [
    { type: "user_message", text: relay },
    { type: "tool_call", name: "follow_workspace_status" },
    { type: "assistant_message", text: "Yes: all four checks passed on the last push." },
  ];
  assert.equal(capturedAnswer(items, "ctx-a11ce0ff"), "Yes: all four checks passed on the last push.");
});

test("the channel a prompt came in on is read from its header, for every shape of batch", () => {
  const at = 0;
  assert.equal(channelOf(channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "text", text: "status of the export?", at }] })), "telegram");
  assert.equal(channelOf(channelInput({ channel: "telegram", name: "", items: [{ kind: "voice", text: "ask the export agent", at, seconds: 12 }] })), "telegram");
  assert.equal(channelOf(channelInput({ channel: "telegram", name: "Dana", items: [{ kind: "voice", text: "one", at, seconds: 3 }, { kind: "text", text: "two", at }, { kind: "voice", text: "three", at, seconds: 4 }] })), "telegram");
  assert.equal(channelOf("what's going on with the export?"), null, "typed in Paseo");
  assert.equal(channelOf("From the developer via the Assistant: Telegram, from Dana (a message):\n\nhi"), null);
});
