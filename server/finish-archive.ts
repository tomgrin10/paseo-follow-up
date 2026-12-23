import { finished, type ArchiveOutcome, type FinishGit } from "../shared/finish";
import type { Workspace } from "../shared/model";

/**
 * Archive N (Home's Ready to archive header) and the agent tool `archive_finished`: one code path. For each workspace
 * the caller found ready to archive (Home's model, `readyToArchive`), it re-reads git right before the call (the
 * stored read may be ten minutes old), restores a `.mcp.json` that is the only change, and sends Paseo's own archive
 * request, never forced (`archive-never-forces`): Paseo refuses a worktree with uncommitted changes and the
 * workspace stays, with Paseo's reason. No agent is messaged or loaded (`archive-never-wakes`).
 */
export type ArchiveResult = { archivedAt?: string | null; error?: string | null; /** Paseo 0.22: why a non-forced archive was held back (a folder with files in it). */ warnings?: { message: string }[]; directoryLeftBehind?: { path: string; reason: string } | null };
export type FinishArchiveDeps = {
  /** A fresh git read of the workspace, stored when it changed (FinishGitReader.read). */
  readGit: (w: Workspace) => Promise<FinishGit>;
  /** `git checkout -- .mcp.json` in the workspace's checkout. */
  restoreMcp: (workspaceId: string) => Promise<boolean>;
  /** Paseo's archive request (`workspaces.archive`), never with force. */
  archive: (workspaceId: string) => Promise<ArchiveResult>;
};

/**
 * What the weekly archive review adds to a workspace's archive (server/archive-review.ts, `review-rereads-before-archive`):
 * its own live check first (never the declared-Done shortcut below), and a `.mcp.json` edit that is saved before it is
 * restored and put back when the workspace stays.
 */
export type ArchiveGuard = { check: (git: FinishGit) => Promise<string | null>; saveMcp: () => Promise<void>; putBackMcp: () => Promise<void> };

/** One workspace: git re-read, `.mcp.json` restored, still finished, Paseo's archive request. Never forced. */
export async function archiveOne(w: Workspace, title: string, deps: FinishArchiveDeps, guard?: ArchiveGuard): Promise<ArchiveOutcome> {
  const done = (outcome: ArchiveOutcome["outcome"], line: string | null, leftBehind?: ArchiveOutcome["leftBehind"]): ArchiveOutcome => ({ workspaceId: w.id, title, outcome, line, ...(leftBehind ? { leftBehind } : {}) });
  let saved = false;
  const run = async (): Promise<ArchiveOutcome> => {
    try {
      let git = await deps.readGit(w);
      const stays = await guard?.check(git);
      if (stays) return done("skipped", stays);
      if (git.mcpOnly) {
        if (guard) { await guard.saveMcp(); saved = true; }
        await deps.restoreMcp(w.id);
        git = await deps.readGit(w);
      }
      // A declared Done is ready to archive on the agent's word; anything else must still be finished on this read.
      if (guard || !w.completion) {
        const now = finished({ ...w, finishGit: git });
        if (!now.finished) return done("skipped", now.stay.line);
      }
      const r = await deps.archive(w.id);
      if (r.error || !r.archivedAt) return done("blocked", `Paseo refused: ${r.error ?? r.warnings?.[0]?.message ?? "not archived"}`);
      return r.directoryLeftBehind ? done("archived", `Folder left on disk: ${r.directoryLeftBehind.reason}`, r.directoryLeftBehind) : done("archived", null);
    } catch (error) {
      return done("failed", error instanceof Error ? error.message : String(error));
    }
  };
  const out = await run();
  if (saved && out.outcome !== "archived") await guard!.putBackMcp().catch(() => undefined);
  return out;
}

export async function archiveFinished(workspaces: readonly Workspace[], titles: ReadonlyMap<string, string>, deps: FinishArchiveDeps): Promise<ArchiveOutcome[]> {
  const out: ArchiveOutcome[] = [];
  for (const w of workspaces) out.push(await archiveOne(w, titles.get(w.id) ?? w.title, deps));
  return out;
}
