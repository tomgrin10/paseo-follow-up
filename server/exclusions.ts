import type { Workspace } from "../shared/model";

/**
 * Moves a stack registered by mistake out of the workspace, or with `only` just those PRs of it (a PR registered under a
 * wrong repository slug, invariant 1059.2 `a-wrong-pr-can-be-taken-out`). Either way the PRs and the tasks that go with them
 * land in the audit (`excludedStacks`, with the reason and time) and can't be registered again. A PR-only exclusion is
 * named after its PRs, never the stack, so the stack's right PRs stay registrable; a task that also waits on other PRs
 * keeps them and only loses the excluded refs.
 */
export function excludeStack(w: Workspace, stack: string, reason: string, obligationIds: string[], at: string, only?: string[]): void {
  const partial = !!only?.length;
  const name = partial ? [...only!].sort().join(", ") : stack;
  if (w.excludedStacks.some(s => s.name === name)) return;
  if (partial) for (const key of only!) if (!w.prs.some(p => p.key === key && p.stack === stack)) throw new Error(`${key} is not registered in stack "${stack}". Give its key as workspace_status lists it.`);
  const prs = w.prs.filter(p => p.stack === stack && (!partial || only!.includes(p.key)));
  if (!prs.length) throw new Error("Stack is not registered in this workspace");
  const keys = new Set(prs.map(p => p.key));
  if (w.prs.some(p => !keys.has(p.key) && p.parent && keys.has(p.parent))) throw new Error("Reconcile dependent PRs in other stacks before excluding this stack");
  if (obligationIds.some(id => !w.obligations.some(o => o.id === id))) throw new Error("An obligation selected for exclusion is not recorded");
  const obligations = w.obligations.filter(o => obligationIds.includes(o.id) || o.afterPrs.length > 0 && o.afterPrs.every(key => keys.has(key)));
  const ids = new Set(obligations.map(o => o.id));
  const mixed = w.obligations.filter(o => !ids.has(o.id) && o.afterPrs.some(key => keys.has(key)));
  if (mixed.length && !partial) throw new Error("Reconcile obligations with dependencies in multiple stacks before excluding this stack");
  if (partial) {
    // A task that waits only on excluded PRs goes with them only when asked (obligationIds): it may be real work to re-point.
    const alone = obligations.filter(o => !obligationIds.includes(o.id));
    if (alone.length) throw new Error(`Task ${alone.map(o => o.id).join(", ")} waits only on ${[...keys].join(", ")}. Re-point it with update_obligation afterPrs first, or pass its id in obligationIds to take it out too.`);
    for (const o of mixed) { o.afterPrs = o.afterPrs.filter(key => !keys.has(key)); o.revision++; }
  }
  w.excludedStacks.push({ name, reason, excludedAt: at, prs, obligations });
  w.prs = w.prs.filter(p => !keys.has(p.key));
  w.obligations = w.obligations.filter(o => !ids.has(o.id));
  for (const b of w.batches.filter(b => b.state === "pending")) {
    b.tasks = b.tasks.filter(t => !keys.has(t.target) && !ids.has(t.target));
    if (!b.tasks.length) { b.state = "cancelled"; b.result = `${partial ? "PR" : "Stack"} excluded from workspace scope: ${reason}`; }
  }
  w.completion = null; w.declaration = null; w.updatedAt = at;
}
