1017. **An item row never shows workspace labels** (`an-item-row-never-shows-workspace-labels`). A Paseo workspace
   label (one the developer set, or one another plugin set, such as "Deferred" while some agent in the workspace has
   messages scheduled) describes the workspace, never one ask. A row whose line is an ask or an update (Needs you,
   Updates: `itemRow`, `shared/home-arrange.ts`) draws no label in any layout. The workspace's own row (any other group)
   and its header, in both the default and the new view, show them. Each label says on hover what it is, with the same
   `hoverTitle` rule as invariant 1009 ("Workspace label: Deferred. It describes this workspace, not one ask or pull
   request."; `workspaceLabelTip`, `shared/workspace-labels.ts`), and a phone long-presses the header's label for the
   same words. It should name who set the label once Paseo records that (its catalog keeps a name and a colour today).
   2026-12-17, the developer on a Needs-you Question row ending in "● Deferred": "why does it say deferred here if you
   don't have deferred messages?" Guarded by `tests/workspace-labels-off-items.test.ts` and the status invariant of the
   same id (`shared/status-invariants.ts`).
