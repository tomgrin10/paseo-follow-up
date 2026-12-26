// Every step of adding, cancelling and removing a GitHub account of Follow-up's own, against gh saying no, gh giving no
// answer, and the worker stopping there (the table in docs/prs.md#another-account, invariant 1404).
import test from "node:test";
import assert from "node:assert/strict";
import { RETRY_MS } from "../server/github-signin";
import type { GithubSignInView } from "../shared/github-signin";
import { ghModel, type Trouble } from "./support/gh-model";
import { until } from "./support/until";

type Model = Awaited<ReturnType<typeof ghModel>>;
type Worker = ReturnType<Model["worker"]>;
/** What Settings shows, in one line. */
const shows = (v: GithubSignInView) => [v.step && `${v.step.state}${v.step.login ? ` ${v.step.login}` : ""}`, ...v.added.map(a => a.why ? `${a.login}: ${a.why}` : a.login), v.putBack && "put back"].filter(Boolean).join(", ");
const known = async (w: Worker) => { w.page.check(); await w.quiet(); return w.page.view(); };
/** Follow-up asks again by itself while the page is open. */
const heals = (m: Model, w: Worker) => until(() => { m.clock += RETRY_MS; w.page.view(); return !w.accounts.owed(); }, "nothing is owed");

const MUTE = "The GitHub CLI didn't answer, so nothing was removed. Try again.", PUT = "put-back.json";
/** The step and gh's command; then for gh failing: what is on disk and what Settings shows; for a worker stopping there: what is on disk; and what both come to. */
const TABLE: { step: "open" | "yes" | "cancel" | "remove"; at: string; fails: [disk: string, shows: string]; stops: string; failed: string; stopped: string }[] = [
  { step: "open", at: "computer --version", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "open", at: "computer config get", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "open", at: "computer auth token", fails: ["", "no-token"], stops: "", failed: "", stopped: "" },
  { step: "yes", at: "ours config get", fails: [`.new ${PUT}`, "failed"], stops: `.new ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer auth status", fails: [`.new ${PUT}`, "failed"], stops: `.new ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer config get", fails: [`carol ${PUT}`, "done carol, carol, put back"], stops: `carol ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "yes", at: "computer auth switch", fails: [`carol ${PUT}`, "done carol, carol, put back"], stops: `carol ${PUT}`, failed: "carol", stopped: "carol" },
  { step: "cancel", at: "ours config get", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "computer auth status", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "ours auth logout", fails: [`.old ${PUT}`, ""], stops: `.old ${PUT}`, failed: "", stopped: "" },
  { step: "cancel", at: "computer config get", fails: [PUT, "put back"], stops: PUT, failed: "", stopped: "" },
  { step: "cancel", at: "computer auth switch", fails: [PUT, "put back"], stops: PUT, failed: "", stopped: "" },
  { step: "remove", at: "computer auth status", fails: ["carol", `done carol, carol: ${MUTE}`], stops: "carol", failed: "carol", stopped: "carol" },
  { step: "remove", at: "computer config get", fails: ["carol", `done carol, carol: ${MUTE}`], stops: "carol", failed: "carol", stopped: "carol" },
  { step: "remove", at: "ours auth logout", fails: ["carol", "done carol, carol: gh couldn't sign carol out"], stops: `.old ${PUT}`, failed: "carol", stopped: "" },
  { step: "remove", at: "computer auth switch", fails: [PUT, "done carol, put back"], stops: PUT, failed: "", stopped: "" },
];

test("add another: every step, with gh saying no, giving no answer, or the worker stopping there, ends with the computer's gh as it was and no login nobody lists", async t => {
  for (const row of TABLE) for (const how of ["no", "mute", "before", "after"] as Trouble[]) {
    const name = `${row.step}, ${row.at}: ${how}`, m = await ghModel(t), w = m.worker(), trouble = { [row.at]: how };
    if (row.step === "open") { m.trouble = trouble; w.page.add(); }
    else if (row.step === "remove") { await w.add("carol"); m.trouble = trouble; w.page.remove("carol"); }
    else { await w.code(); w.yes("carol"); m.trouble = trouble; if (row.step === "cancel") w.page.cancel(); else w.ends(); }
    let next = w;
    if (how === "no" || how === "mute") {
      await w.quiet();
      assert.deepEqual([m.disk(), shows(w.page.view()).replace(/ \((exit 1|no answer)\).*/, "")], row.fails, name);
      m.trouble = {}; await heals(m, w); await w.quiet();
    } else {
      await until(() => m.reached, name); assert.equal(m.disk(), row.stops, name);
      m.trouble = {}; next = m.worker(); await next.accounts.restore();
    }
    const end = how === "no" || how === "mute" ? row.failed : row.stopped;
    assert.deepEqual([m.disk(), (await known(next)).added.map(a => a.login).join(), m.settled()], [end, end, { halfWay: false, shared: true, stray: [] }], `${name}: in the end`);
  }
});

test("add another: Add waits for what the last worker left, so a sign-in it hadn't finished is not lost", async t => {
  const m = await ghModel(t), first = m.worker(); await first.code(); first.yes("carol");
  m.trouble = { "ours config get": "before" }; first.ends(); await until(() => m.reached, "stopped"); m.trouble = {};
  const w = m.worker(); await w.code(); assert.deepEqual(w.accounts.list(), ["carol"]);
  await w.accounts.restore(); w.page.cancel(); await w.quiet();
  assert.deepEqual([m.disk(), m.settled()], ["carol", { halfWay: false, shared: true, stray: [] }]);
});

test("add another: a Cancel in the last moment is honoured; one that comes later still shows the account", async t => {
  for (const [at, kept] of [["ours config get", []], ["computer auth status", []], ["computer auth switch", ["carol"]]] as const) {
    const m = await ghModel(t); let on = false;
    const w: Worker = m.worker({ run: (bin, args, env) => { const now = on && `${env.GH_CONFIG_DIR === m.computer ? "computer" : "ours"} ${args.slice(0, 2).join(" ")}` === at; if (now) { on = false; assert.deepEqual([w.page.cancel().step, w.page.view().looking], [null, true], "the page keeps reading"); } return m.run(bin, args, env); } });
    await w.code(); w.yes("carol"); on = true; w.ends(); await until(() => !on, at); await w.quiet();
    assert.deepEqual([w.page.view().added.map(a => a.login), w.page.view().step, m.settled()], [kept, null, { halfWay: false, shared: true, stray: [] }], at);
  }
});

test("add another: a Cancel after saying yes as an account the computer has says that its login was replaced", async t => {
  const m = await ghModel(t), w = m.worker(), had = m.ring.get("alice"); await w.code(); w.yes("alice"); w.page.cancel(); await w.quiet();
  assert.notEqual(m.ring.get("alice"), had); assert.deepEqual([w.page.view().step!.state, w.page.view().step!.login, w.accounts.list(), m.settled().shared], ["already", "alice", [], true]);
});

test("add another: gh giving no token is not GitHub refusing the account; a sign-out on the computer that took it along is said", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol");
  m.locked = true; assert.deepEqual((await known(w)).added.map(a => a.lost), [false], "a locked keyring");
  m.locked = false; m.trouble = { "ours auth token": "mute" }; assert.deepEqual((await known(w)).added.map(a => a.lost), [false]);
  m.trouble = {}; m.ring.delete("carol"); assert.deepEqual((await known(w)).added.map(a => a.lost), [true], "gh has it no more");
  m.ring.set("carol", "ended"); m.dead.add("ended"); assert.deepEqual((await known(w)).added.map(a => a.lost), [true], "GitHub refuses it");
});

test("add another: whether the computer is signed in comes from its own accounts, never from Follow-up's", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); m.dead.add(m.ring.get("alice")!);
  assert.equal((await known(w)).login, "refused");
  m.trouble = { "computer auth status": "mute" }; assert.equal((await known(w)).login, "on", "gh not saying who is there is no refusal");
});

test("add another: the command names the account active now, and the row goes by itself once gh is right", async t => {
  const m = await ghModel(t); m.signIn("bob"); m.switchTo("alice"); const w = m.worker(); m.trouble = { "computer auth switch": "no" }; await w.add("carol");
  assert.match(w.page.view().putBack!, /--user alice$/);
  m.switchTo("bob"); await until(() => { m.clock += RETRY_MS; return /--user bob$/.test(w.page.view().putBack ?? ""); }, "bob's command");
  m.trouble = {}; await until(() => { m.clock += RETRY_MS; return w.page.view().putBack === null; }, "the row gone");
  assert.deepEqual([m.read(m.computer).user, m.settled()], ["bob", { halfWay: false, shared: true, stray: [] }]);
});

test("add another: an account the computer signs in to later is the computer's too, and is not signed out with ours", async t => {
  const m = await ghModel(t), w = m.worker(); await w.add("carol"); assert.equal((await known(w)).added[0]!.both, false);
  m.signIn("carol"); const v = await known(w);
  assert.deepEqual([[...v.accounts].sort(), v.added.map(a => [a.login, a.both])], [["alice", "carol"], [["carol", true]]]);
  // Its list of accounts can't be read: not "no accounts", so nothing is signed out.
  m.trouble = { "computer auth status": "no", "computer config get": "no" }; w.page.remove("carol"); assert.deepEqual(w.page.view().added, [], "gone from the page at once"); await w.quiet();
  assert.equal(w.page.view().added[0]!.why, MUTE); assert.ok(m.ring.has("carol"));
  m.trouble = {}; w.page.remove("carol"); await w.quiet();
  assert.deepEqual([w.page.view().added, m.disk(), m.ring.has("carol"), m.runs.some(x => /logout/.test(x))], [[], "", true, false]);
});
