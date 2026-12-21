import type { Tr } from "../shared/i18n";
import type { Range } from "../shared/search";
import type { Activity } from "../shared/activity";

/** Only for the worker's signed-off answer status. Answer text after the separator stays verbatim.
 * Search ranges refer to the original English line. Map a hit in the status to its whole translation. */
export function readStatus(tr: Tr, text: string, ranges: Range[] = []) {
  const prefix = "Marked read";
  if (text !== prefix && !text.startsWith(prefix + " · ")) return { text, ranges };
  const label = tr("moves.signedOff");
  if (label === prefix) return { text, ranges };
  const delta = label.length - prefix.length;
  const mapped: Range[] = [];
  for (const [a, b] of ranges) {
    const start = a < prefix.length ? 0 : a + delta;
    const end = b <= prefix.length ? label.length : b + delta;
    const last = mapped[mapped.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else mapped.push([start, end]);
  }
  return { text: label + text.slice(prefix.length), ranges: mapped };
}

export function activityDetail(tr: Tr, row: Pick<Activity, "key" | "detail" | "detailBy">, ranges: Range[] = []) {
  const text = row.detail ?? "";
  return row.key.startsWith("answered:") && row.detailBy !== "agent" ? readStatus(tr, text, ranges) : { text, ranges };
}
