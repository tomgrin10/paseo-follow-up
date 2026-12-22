import { useText } from "./i18n";
import { useState } from "react";
import { View } from "react-native";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useRoutedRpc as useRpc } from "./fleet";
import { answerStillNeededRpc } from "../shared/contracts";
import { quietAge } from "../shared/still-needed-setting";
import { age } from "../shared/inbox";
import type { Alert } from "../shared/alerts";
import { Pressable, Text } from "./text";
import { BarBtn } from "./action-row";
import { RevealScope } from "./dismiss";
import { runAction } from "./toast-store";
import type { Theme } from "./kit";
import { withAlpha } from "./theme";
import { ItemReplyForm, ItemReplyLink, type ItemReplyOf } from "./item-reply";

/**
 * The Still needed? row (shared/still-needed.ts, one-row-for-old-tasks): every task nobody touched for the setting's
 * days, in one Needs-you row at the head of Home. Folded, it says how many; open, each task is a line with its title,
 * its workspace and how long it has been quiet, and Keep (quiet for another period) and Drop (waived with a note).
 * The row has no Remove: a quiet task leaves it only by an answer or a change of its own
 * (tasks-are-never-dropped-silently). Each press goes to the host that owns the task's workspace (fleet routing).
 */
export function StillNeededRow({ theme, compact, stacked, alert, onAnswered }: {
  theme: Theme; compact: boolean; stacked: boolean; alert: Alert;
  /** After an answer: Home's rows read again (the row's count, or the row gone). */
  onAnswered: () => void;
}) {
  const tr = useText();
  const c = theme.colors;
  const toast = useToast();
  const answer = useRpc(answerStillNeededRpc);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const tasks = (alert.tasks ?? []).filter(t => !done.has(`${t.workspaceId}:${t.obligationId}`));
  const tone = c.statusWarning;
  const when = age(alert.since, Date.now());
  const press = (t: NonNullable<Alert["tasks"]>[number], choice: "keep" | "drop") => void runAction({
    label: choice === "keep" ? tr("app.stillNeeded.keep") : tr("app.stillNeeded.drop"), toast,
    run: () => answer({ workspaceId: t.workspaceId, obligationId: t.obligationId, expectedRevision: t.revision, answer: choice }),
    success: r => r.text,
    // Off the row on the click, back if the server refuses (a-click-draws-in-its-frame).
    optimistic: () => {
      const id = `${t.workspaceId}:${t.obligationId}`;
      setDone(s => new Set([...s, id]));
      return { confirm() {}, drop: () => setDone(s => new Set([...s].filter(x => x !== id))) };
    },
    onSuccess: onAnswered,
    failure: choice === "keep" ? tr("app.stillNeeded.couldnTKeepIt") : tr("app.stillNeeded.couldnTDropIt"),
  }, `still-needed:${t.workspaceId}:${t.obligationId}`);
  if (!tasks.length) return null;
  const toggle = <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={open ? tr("app.stillNeeded.hideTasks") : tr("app.stillNeeded.showTasks", { count: tasks.length })}
    onPress={() => setOpen(o => !o)} hitSlop={6}
    style={(s: { hovered?: boolean; pressed?: boolean }) => ({ flexDirection: "row", alignItems: "center", gap: 4, minHeight: compact ? 44 : 28, paddingHorizontal: 8, borderRadius: 6, backgroundColor: s.pressed ? c.surface2 : s.hovered ? c.surface1 : "transparent" })}>
    <Text style={{ color: c.foreground, fontSize: compact ? 14 : 12, fontWeight: "500" }}>{open ? tr("app.stillNeeded.hide") : tr("app.stillNeeded.review")}</Text>
    <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
  </Pressable>;
  const glyph = <View style={{ width: compact ? 18 : 16, alignItems: "center", paddingTop: compact || stacked ? 2 : 0 }}><Icon name="ListChecks" size={compact ? 17 : 15} color={tone} /></View>;
  const head = stacked
    ? <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: "500" }}>{alert.title}</Text>
          <Text style={{ color: c.foregroundMuted, fontSize: 12, paddingTop: 2, fontVariant: ["tabular-nums"] }}>{when}</Text>
        </View>
        {alert.detail && <Text numberOfLines={2} style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{alert.detail}</Text>}
        <View style={{ flexDirection: "row", marginTop: compact ? 4 : 2, marginLeft: -8 }}>{toggle}</View>
      </View>
    : <>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "60%", color: c.foreground, fontSize: 13, fontWeight: "500" }}>{alert.title}</Text>
          {alert.detail && <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12 }}>{alert.detail}</Text>}
        </View>
        {toggle}
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{when}</Text>
      </>;
  return <RevealScope accessibilityLabel={tr("app.alertRows.needsYou", { alert: alert.title })}
    style={{ borderLeftWidth: 2, borderLeftColor: withAlpha(tone, 0.9), ...(compact ? { borderBottomWidth: 1, borderBottomColor: withAlpha(c.border, 0.6) } : {}) }}>
    <View style={{ flexDirection: "row", alignItems: stacked ? "flex-start" : "center", gap: 10, minHeight: compact ? 56 : 46, paddingLeft: compact ? 14 : stacked ? 12 : 16, paddingRight: stacked && !compact ? 12 : 16, paddingVertical: compact ? 12 : stacked ? 8 : 5 }}>
      {glyph}
      {head}
    </View>
    {open && <View accessibilityRole="list" style={{ paddingLeft: compact ? 42 : stacked ? 38 : 42, paddingRight: stacked && !compact ? 12 : 16, paddingBottom: compact ? 10 : 8, gap: compact ? 0 : 2 }}>
      {tasks.map((t, i) => {
        const reply: ItemReplyOf = { target: { workspaceId: t.workspaceId, task: t.obligationId }, title: t.title, repliedAt: t.repliedAt };
        return <View key={`${t.workspaceId}:${t.obligationId}`} accessibilityLabel={tr("app.stillNeeded.taskLabel", { title: t.title, workspace: t.workspaceTitle, age: quietAge(t.quietDays) })}
        style={{ paddingVertical: compact ? 10 : 6, ...(i ? { borderTopWidth: 1, borderTopColor: withAlpha(c.border, 0.5) } : {}) }}>
        <View style={{ flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: stacked ? 6 : 10 }}>
        <View style={{ flex: stacked ? undefined : 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={2} style={{ color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 19 : 17 }}>{t.title}</Text>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{tr("app.stillNeeded.whereAndAge", { workspace: t.workspaceTitle, age: quietAge(t.quietDays) })}</Text>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 4 }}>
          {!stacked && <ItemReplyLink reply={reply} theme={theme} compact={compact} />}
          <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.stillNeeded.keep"), icon: "Check", key: null }} onPress={() => press(t, "keep")} />
          <BarBtn c={c} compact={compact} small primary={false} disabled={false} b={{ name: tr("app.stillNeeded.drop"), icon: "X", key: null }} onPress={() => press(t, "drop")} />
          {stacked && <View style={{ marginLeft: 6 }}><ItemReplyLink reply={reply} theme={theme} compact={compact} /></View>}
        </View>
        </View>
        <ItemReplyForm reply={reply} theme={theme} compact={compact} />
      </View>; })}
    </View>}
  </RevealScope>;
}
