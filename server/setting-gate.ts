import { clip, PLAN_CHANGES_MAX } from "../shared/plan-change";
import type { AgentTool } from "./agent-actions";
import { ON_A_CARD, type CardWorld } from "./card-acts";
import { isSetting, startsOf } from "./setting-rules";
import { capturedWrites } from "./write-notes";

/**
 * a-setting-that-starts-something-takes-a-press (docs/ai-roles.md#settings-on-their-word): right before a settings tool
 * saves for the Assistant. One that starts something (server/setting-rules.ts) goes on a card whatever was said, the whole
 * call with it. Any other is done at once when the developer wrote something this turn, and its reply holds the old value;
 * in a turn nobody but a notice or another agent started, it goes on a card too. Every other caller's runs as it is.
 */
type Args = Record<string, any>;
export type SettingGate = {
  /** Whether this caller is the Assistant that runs now. */ applies(caller: string): Promise<boolean>;
  /** Whether the developer wrote a message of their own this turn. One that can't be read says no. */ said(caller: string): Promise<boolean>;
  world(): Promise<CardWorld>;
  /** Puts the call on a card that says what starts. Nothing of it is done. */ card(caller: string, tool: AgentTool, args: Args, why: string): Promise<Record<string, unknown>>;
};
/** `args`: the tool's own, for the card. `change`: as it is saved. `before`: what its read answers now. */
export type SettingCall = { args: Args; change: Args; before(): Promise<Args | null> };

export async function changeSetting(gate: SettingGate | undefined, caller: string, tool: AgentTool, call: SettingCall, work: (/** Goes with the save, which then refuses when it would do something else than was checked. */ carries?: Args) => Promise<unknown>): Promise<unknown> {
  if (!gate || !isSetting(tool, call.change) || !await gate.applies(caller)) return work();
  const [before, world] = await Promise.all([call.before().catch(() => null), gate.world()]), starts = startsOf(tool, call.change, before, world);
  if (starts.length) return gate.card(caller, tool, call.args, "More can happen by itself afterwards, or it can't be put back from here, so it takes your press.");
  if (!await gate.said(caller)) return gate.card(caller, tool, call.args, "You didn't ask for it just now, so it takes your press.");
  const { out, changed } = await capturedWrites(() => work(tool === "set_pr_workflow" ? ON_A_CARD.set_pr_workflow!.carries!(call.change, world) : undefined));
  if (!changed.length) return out;
  return { done: true, tool, changed: changed.slice(0, PLAN_CHANGES_MAX).map(c => ({ at: c.at, before: clip(c.before), after: clip(c.after) })), ...(changed.length > PLAN_CHANGES_MAX ? { more: changed.length - PLAN_CHANGES_MAX } : {}),
    next: `It is done. Tell them in one line what it is now and what it was before${changed.some(c => c.before === null) ? " (null: nothing was set, so its default counted)" : ""}.` };
}
