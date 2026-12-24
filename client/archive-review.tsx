import { useState } from "react";
import { View } from "react-native";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { archiveReviewActRpc, archiveReviewPickRpc } from "../shared/contracts";
import { VERDICTS, rowOpen, type ReviewRow, type ReviewView, type Verdict } from "../shared/archive-review";
import { BarBtn } from "./action-row";
import { ArchiveConfirm } from "./archive-all";
import { DismissX, RevealScope } from "./dismiss";
import { useRoutedRpc as useRpc } from "./fleet";
import { useText } from "./i18n";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";
import { Button, type Theme } from "./kit";
import { Spinner } from "./motion";
import { RichText } from "./rich-text";
import { useSteadyWidth } from "./steady-width";
import { Pressable, Text } from "./text";
import { withAlpha } from "./theme";
import { runAction } from "./toast-store";

/**
 * The weekly archive review's card in Needs you (shared/archive-review.ts): Proven safe, Loose ends and Can't prove,
 * each workspace with the reviewer's one line. Archive N proven opens a confirm with every one of them in view, and
 * sends exactly those; a Can't prove row is archived alone; a loose end can only be opened or kept
 * (`review-archives-only-picks`). What stayed says why on its row. The reviewer read other
 * people's words, so its line is plain text: nothing in it is a link to press.
 */
const FIRST = 3;
/** Each group's glyph; and the order of its rows: one that needs a look is never under the fold, what is settled goes last. */
const GLYPH = { proven: "Check", loose_ends: "CircleAlert", cant_prove: "CircleHelp" };
const ORDER = { stayed: 0, archiving: 1, open: 2, archived: 3 };
/** Narrower than this, a row puts its words and buttons under its title: beside three buttons they need the rest. */
const BESIDE = 560;
export function ArchiveReviewCard({ theme, compact, stacked: narrow, view, reply = null, openAgent, onChanged }: {
  theme: Theme; compact: boolean; stacked: boolean; view: ReviewView;
  /** Its Reply, while somebody can answer it: the words go to the Assistant (everything-in-needs-you-takes-a-reply). */
  reply?: ItemReplyOf | null; openAgent?: (agentId: string) => void; onChanged: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  // By the card's own width: Home's column is as narrow as the sidebar beside an open pane.
  const [width, setWidth] = useSteadyWidth(0);
  const stacked = narrow || width > 0 && width < BESIDE;
  const toast = useToast();
  const pick = useRpc(archiveReviewPickRpc);
  const act = useRpc(archiveReviewActRpc);
  const [open, setOpen] = useState<readonly Verdict[]>([]);
  const [confirming, setConfirming] = useState(false);
  // Drawn in the click's frame, by what was clicked: a kept row (or the closed card) is gone, and a picked one reads
  // Archiving while the worker's copy is still the one it was picked from.
  const [clicked, setClicked] = useState<readonly string[]>([]);
  const gone = (id: string) => `${view.id}:${id}`, sent = (r: ReviewRow) => `${gone(r.workspaceId)}:${r.state}:${r.note}`;
  const rows = view.rows.filter(r => !clicked.includes(gone(r.workspaceId))).map(r => clicked.includes(sent(r)) ? { ...r, state: "archiving" as const, note: null } : r);
  const run = (label: string, work: () => Promise<unknown>, draws: readonly string[] = [], success: string | null = null) => {
    const drop = () => setClicked(k => k.filter(x => !draws.includes(x)));
    void runAction({ label, toast, run: work, success, failure: tr("app.archiveReview.failedToSave"), onSuccess: onChanged,
      optimistic: () => { setClicked(k => [...k, ...draws]); return { confirm() {}, drop }; } }, `archive-review:${label}:${draws.join()}`);
    return drop;
  };
  const archive = (picked: readonly ReviewRow[]) => {
    setConfirming(false);
    // The worker's answer shows long before this; it only frees a retry that came back with the same words.
    setTimeout(run(tr("app.archiveReview.archive"), () => pick({ review: view.id, workspaceIds: picked.map(r => r.workspaceId) }), picked.map(sent)), 15_000);
  };
  const pad = compact ? 14 : stacked ? 12 : 16;
  const muted = { color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 } as const;
  const strong = { color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "600" } as const;
  const part = { paddingHorizontal: pad, paddingVertical: 6, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.6) };
  const pair = { flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 2 : 10 } as const;
  const button = (name: string, onPress: () => void) => <BarBtn key={name} c={c} compact={compact} small primary={false} disabled={false} b={{ name, icon: "", key: null }} onPress={onPress} />;

  const line = (r: ReviewRow) => {
    const waits = rowOpen(r), stayed = r.state === "stayed";
    const words = [waits ? r.note ?? r.line : r.state === "archived" ? tr("app.archiveReview.archived") : tr("app.archiveReview.archiving"), !waits && r.note, r.suggested && tr("app.archiveReview.suggested")].filter(Boolean).join(" · ");
    return <View key={r.workspaceId} testID={`archive-review-${r.state}`} style={{ ...pair, gap: stacked ? 6 : 10, minHeight: 42, paddingVertical: compact ? 10 : 5, borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.5) }}>
      <View style={{ ...pair, flex: stacked ? undefined : 1, minWidth: 0 }}>
        <RichText plain numberOfLines={2} style={{ ...strong, fontWeight: "500", ...(stacked ? {} : { flexShrink: 0, maxWidth: "45%" }), ...(waits ? {} : { color: c.foregroundMuted }) }}>{r.title}</RichText>
        <Text style={{ ...muted, flexShrink: 1, ...(stayed || (waits && r.verdict === "loose_ends") ? { color: c.statusWarning } : {}) }}>{words}</Text>
      </View>
      {r.state === "archiving" ? <Spinner color={c.foregroundMuted} label={words} /> : waits && <View style={{ flexDirection: "row", gap: 6 }}>
        {r.agentId && openAgent && (stayed || r.verdict === "loose_ends") && button(tr("app.archiveReview.open"), () => openAgent(r.agentId!))}
        {(r.verdict === "cant_prove" || (stayed && r.verdict === "proven")) && button(tr("app.archiveReview.archive"), () => archive([r]))}
        {button(tr("app.archiveReview.keep"), () => run(tr("app.archiveReview.keep"), () => act({ action: "keep", workspaceIds: [r.workspaceId] }), [gone(r.workspaceId)]))}
      </View>}
    </View>;
  };

  const group = (verdict: Verdict) => {
    const all = rows.filter(r => r.verdict === verdict).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
    if (!all.length) return null;
    const ready = verdict === "proven" ? all.filter(r => r.state === "open") : [], count = ready.length;
    // The confirm shows every workspace it archives.
    const asking = confirming && count > 0;
    const shown = asking || open.includes(verdict) ? all : all.filter((r, i) => i < FIRST || r.state === "stayed");
    const title = tr("app.archiveReview.archiveProven", { count });
    return <View key={verdict} style={part}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 34 }}>
        <Icon name={GLYPH[verdict]} size={14} color={verdict === "proven" ? c.statusSuccess : verdict === "loose_ends" ? c.statusWarning : c.foregroundMuted} />
        <Text style={{ ...strong, fontSize: 13 }}>{verdict === "proven" ? tr("app.archiveReview.proven") : verdict === "loose_ends" ? tr("app.archiveReview.loose_ends") : tr("app.archiveReview.cant_prove")}</Text>
        <Text style={{ ...muted, flex: 1 }}>{all.length}</Text>
        {count > 0 && !asking && <Button testID="archive-review-archive" theme={theme} compact={compact} kind="primary" title={title} onPress={() => setConfirming(true)} />}
      </View>
      {asking && <ArchiveConfirm testID="archive-review" theme={theme} big={compact} count={count} title={title} onGo={() => archive(ready)} onCancel={() => setConfirming(false)} />}
      {shown.map(line)}
      {shown.length < all.length && <Pressable accessibilityRole="button" onPress={() => setOpen(o => [...o, verdict])} style={{ minHeight: compact ? 44 : 28, justifyContent: "center", alignSelf: "flex-start" }}>
        <Text style={muted}>{tr("app.archiveReview.more", { count: all.length - shown.length })}</Text>
      </Pressable>}
    </View>;
  };

  const running = view.state === "running", failed = view.state === "failed", count = view.count;
  if (clicked.includes(view.id) || !(running || failed || rows.length)) return null;
  const about = running ? `${tr("app.archiveReview.running", { count, read: view.read })}${view.reason ? ` \u00b7 ${view.reason}` : ""}` : failed ? tr("app.archiveReview.failed", { reason: view.reason ?? "" }) : tr("app.archiveReview.checked", { count });
  const title = tr("app.archiveReview.title"), hide = tr("app.archiveReview.hide");
  return <RevealScope accessibilityLabel={`${title}. ${about}`} onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) }}>
    <View testID="archive-review" style={{ flexDirection: "row", gap: 10, paddingHorizontal: pad, paddingVertical: 10 }}>
      <View style={{ width: 16, alignItems: "center", paddingTop: 2 }}>{running ? <Spinner color={c.foregroundMuted} size={14} label={about} /> : <Icon name="Archive" size={15} color={failed ? c.statusWarning : c.foregroundMuted} />}</View>
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        {/* The title sits on the reason's first line, as the icon does; the 1 is half their line heights' difference. */}
        <View style={{ ...pair, ...(stacked ? {} : { alignItems: "flex-start" as const }) }}><Text style={{ ...strong, flexShrink: 0 }}>{title}</Text><Text style={{ ...muted, flexShrink: 1, marginTop: stacked ? 0 : 1 }}>{about}</Text></View>
        {(failed || stacked && reply) && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 }}>{failed && button(tr("app.archiveReview.again"), () => run(tr("app.archiveReview.again"), () => act({ action: "start" })))}{stacked && reply && <ItemReplyLink reply={reply} theme={theme} compact={compact} />}</View>}
      </View>
      {/* On the title's line too: the link's press box is 12 taller than that line. */}
      {!stacked && reply && <View style={{ marginVertical: -6 }}><ItemReplyLink reply={reply} theme={theme} compact={compact} /></View>}
      {!running && <DismissX theme={theme} compact={compact} label={hide} onPress={() => run(hide, () => act({ action: "close" }), [view.id], tr("app.archiveReview.hidden"))} />}
    </View>
    {reply && <View style={{ paddingLeft: pad + 26, paddingRight: pad }}><ItemReplyForm reply={reply} theme={theme} compact={compact} style={{ marginBottom: 10 }} /></View>}
    {VERDICTS.map(group)}
    {view.when && <View style={part}><Text style={muted}>{tr("app.archiveReview.foot", { when: view.when })}{view.later ? ` · ${tr("app.archiveReview.later", { count: view.later })}` : ""}</Text></View>}
  </RevealScope>;
}
