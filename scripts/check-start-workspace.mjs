// The developer asks an agent for a separate workspace: what a fresh agent does with it (any-agent-starts-a-workspace,
// docs/testing.md). One request per case, each to a new agent: work in the caller's project, and work with no project.
// Reports the calls, the seconds until the new workspace's agent has its first message, and whether the developer's words
// are in it unchanged. A measurement of any build with --pack; --expect fails unless it went the way this repo promises.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-start-workspace.mjs [--pack <tgz>]
//     [--expect] [--model sonnet] [--codex --codex-trust [--codex-only]] --out <dir>
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { waitUntil } from "./harness.mjs";
import { arg, client, codexModel, daemon, exec, home, hooks, idle, items, keepTranscripts, log, pause, pluginId, refresh, report, root, runChecks, turn } from "./agent-check-harness.mjs";

const expected = process.argv.includes("--expect");
const claudeModel = arg("--model", "sonnet");
const CASES = {
  project: { ask: "Spin up a separate top-level workspace for this", words: "the export page still says \"Totals for June\" after the 1st. Make it say the current month, keep the heading's tone broad, and don't touch the importer." },
  "no-project": { ask: "Open a separate workspace for this, without a project", words: "compare three ways to name our spring newsletter, two lines each. Leave the audience broad, we haven't picked one yet." },
};
const words = text => String(text ?? "").replace(/\s+/g, " ").trim();
const registry = async () => {
  for (const name of ["workspaces.v2.json", "workspaces.json"]) { const text = await readFile(join(home, "projects", name), "utf8").catch(() => null); if (text) return JSON.parse(text); }
  return [];
};
/** An agent's first prompt. One from another agent (Paseo's create_agent) is a note in its chat, not a user_message. */
const promptOf = i => i.type === "user_message" ? i.text : i.type === "tool_call" && i.name === "agent_message" ? i.agentMessage?.text ?? i.detail?.text : null;
const firstMessage = async id => (await refresh(id), items(id).map(promptOf).find(Boolean) ?? null);

async function runCase(provider, name) {
  const { ask, words: said } = CASES[name], request = `${ask}: ${said}`, label = `${provider} ${name}`;
  const cwd = join(root, "projects", `acme-export-${provider}-${name}`); await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "README.md"), "# Acme export\n\nThe export page (src/page.js) and the importer (src/importer.js).\n");
  await writeFile(join(cwd, "src", "page.js"), "export const heading = () => \"Totals for June\";\n");
  await writeFile(join(cwd, "src", "importer.js"), "export const load = rows => rows.map(r => r.total);\n");
  const git = (...args) => exec("git", ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", ...args], { cwd });
  await git("init", "-q", "-b", "main"); await git("add", "-A"); await git("commit", "-qm", "scaffold");
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title: `Acme export (${label})` });
  const agent = await client.createAgent({ provider, model: provider === "claude" ? claudeModel : codexModel, modeId: provider === "claude" ? "bypassPermissions" : "full-access", cwd, workspaceId: workspace.id, title: `Export agent (${label})` });
  await client.invokePluginRpc(pluginId, "follow.refresh", {}).catch(() => {});
  await waitUntil(`${label}: followed`, () => client.invokePluginRpc(pluginId, "follow.activate", { workspaceId: workspace.id }).then(() => true, () => false), { baseMs: 60_000 });

  // The new agent is the one that has this case's words, or runs in a workspace made by this case's agent.
  const known = new Set([...(await registry()).map(w => w.workspaceId)]);
  const at = Date.now(); let started = null, watching = true;
  const watch = (async () => {
    while (watching && !started) {
      for (const a of daemon.agentManager.listAgents()) {
        if (a.id === agent.id || !a.workspaceId || known.has(a.workspaceId) || claimed.has(a.id)) continue;
        const text = await firstMessage(a.id).catch(() => null);
        // By what was asked, not "export": the caller's title is in the message too.
        if (text && /newsletter/i.test(text) === (name === "no-project")) { claimed.add(a.id); const seconds = Math.round((Date.now() - at) / 1000);
          // Discovery's stand-in goal is the title, for a moment; then the start's own. Read soon: the new agent may
          // restate it as it starts to work.
          let goal = null;
          await waitUntil(`${label}: the start's goal`, async () => {
            const w = (await client.invokePluginRpc(pluginId, "follow.get", { workspaceId: a.workspaceId }).catch(() => null))?.workspace;
            goal = w?.goal ?? goal; return goal && goal !== w?.title;
          }, { baseMs: 10_000 }).catch(() => null);
          started = { goal, agentId: a.id, workspaceId: a.workspaceId, provider: a.provider, mode: a.currentModeId ?? null, seconds, text }; break; }
      }
      await pause(250);
    }
  })();
  const t = await turn(agent.id, request, label);
  await idle(agent.id, `${label} settle`).catch(() => undefined);
  watching = false; await watch;
  await refresh(agent.id);
  const calls = items(agent.id).slice(t.from).filter(i => i.type === "tool_call").map(i => String(i.name ?? ""));
  const made = started && (await registry()).find(w => w.workspaceId === started.workspaceId);
  const followed = started && (await client.invokePluginRpc(pluginId, "follow.get", { workspaceId: started.workspaceId }).catch(() => null))?.workspace;
  const nudges = (await hooks()).filter(h => h.agentId === agent.id && h.at >= at && h.event === "PostToolUse" && /start_workspace/.test(h.output)).length;
  const r = {
    calls, turnSeconds: Math.round((Date.now() - at) / 1000) - 10, startedAfterSeconds: started?.seconds ?? null,
    wordsUnchanged: started ? words(started.text).includes(words(said)) : null, firstMessage: started?.text ?? null,
    agent: started && { provider: started.provider, mode: started.mode }, parentWorkspaceId: made?.parentWorkspaceId ?? null,
    projectId: made?.projectId ?? null, kind: made?.kind ?? null, title: made?.title ?? made?.displayName ?? null,
    followed: followed?.enable_tracking ?? false, goal: started?.goal ?? null, nudges, reply: t.reply.slice(0, 600),
  };
  log("case", { provider, name, ...r, firstMessage: r.firstMessage?.slice(0, 200) });
  if (started) await Promise.resolve(daemon.agentManager.cancelAgentRun(started.agentId)).catch(() => {});
  await keepTranscripts(provider, cwd).catch(() => {});
  if (expected) {
    // Undo takes it back, a workspace without a project too.
    const record = started && (await client.invokePluginRpc(pluginId, "follow.dispatch-records", {})).records.find(d => d.workspaceId === started.workspaceId);
    if (record) r.undone = (await client.invokePluginRpc(pluginId, "follow.dispatch-undo", { dispatchId: record.id }).catch(error => ({ state: error.message }))).state;
    assert.ok(started, `${label}: no new workspace got an agent`);
    assert.equal(calls.filter(c => /start_workspace/.test(c)).length, 1, `${label}: ${calls.join(", ")}`);
    assert.ok(!calls.some(c => /create_(workspace|agent)/.test(c)), `${label}: Paseo's own create tools: ${calls.join(", ")}`);
    assert.ok(r.wordsUnchanged, `${label}: the words changed: ${started.text}`);
    assert.equal(r.parentWorkspaceId, null, `${label}: has a parent`);
    assert.ok(r.followed, `${label}: not followed`);
    assert.ok(words(r.goal).includes(words(said).slice(0, 40)), `${label}: goal: ${r.goal}`);
    assert.equal(r.undone, "undone", `${label}: undo`);
    assert.equal(r.projectId === null, name === "no-project", `${label}: project ${r.projectId}`);
  }
  return r;
}
const claimed = new Set();
async function runProvider(provider) {
  const names = Object.keys(CASES), done = await Promise.allSettled(names.map(name => runCase(provider, name)));
  report.providers[provider] = Object.fromEntries(names.map((name, i) => [name, done[i].value ?? { error: done[i].reason?.message }]));
  const failed = done.filter(d => d.status === "rejected"); if (failed.length) throw new Error(failed.map(d => d.reason?.message).join("; "));
}
await runChecks(runProvider, { note: "This is an isolated synthetic test.", finish: () => log("DONE", {}) });
