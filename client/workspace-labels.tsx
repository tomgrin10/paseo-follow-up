import { useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";
import { Pressable, Text } from "./text";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";
import { workspaceLabelTip } from "../shared/workspace-labels";
import type { PaseoWorkspaces } from "./home-data";
import type { Colors } from "./theme";

/**
 * Paseo's workspace labels as Follow-up draws them (`an-item-row-never-shows-workspace-labels`): a muted dot and the
 * name, on a workspace's own row (Home's detail line) and in its header, never on an item's line. Hovering one says
 * what it is (invariant 1009's rule, `hoverTitle`); a phone long-presses the header's label for the same words. A
 * row's label takes no press of its own, so the row's long-press still opens its menu.
 */
export function WorkspaceLabel({ name, c, size, pressable = false }: { name: string; c: Colors; size: number; /** The header's: a long-press shows the tip where there is no hover. */ pressable?: boolean }) {
  const t = useText();
  const tip = workspaceLabelTip(name, t);
  const body = <>
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.foregroundMuted }} />
    <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: size }}>{name}</Text>
  </>;
  const style = { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, flexShrink: 1, minWidth: 0 };
  if (!pressable) return <View ref={hoverTitle(tip).ref as never} accessibilityLabel={tip} style={style}>{body}</View>;
  return <Pressable {...hoverTitle(tip)} accessibilityRole="text" accessibilityLabel={tip} style={style}>{body}</Pressable>;
}

/** The header's line of labels (client/header.tsx, client/view-r-header.tsx); nothing when the workspace has none. */
export function WorkspaceLabels({ labels, c, size }: { labels: readonly string[]; c: Colors; size: number }) {
  return labels.length ? <View testID="follow-up-workspace-labels" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, rowGap: 2 }}>
    {labels.map(l => <WorkspaceLabel key={l} name={l} c={c} size={size} pressable />)}
  </View> : null;
}

const noSubscribe = () => () => undefined;
const SEP = "\u0000";
/** A workspace's labels from Paseo's workspace list (no read of its own), stable while they don't change. */
export function useWorkspaceLabels(paseo: Pick<PaseoWorkspaces, "subscribe" | "get"> | undefined, workspaceId: string): readonly string[] {
  const joined = useSyncExternalStore(paseo?.subscribe ?? noSubscribe, () => (paseo?.get(workspaceId)?.labels ?? []).join(SEP), () => "");
  return useMemo(() => joined ? joined.split(SEP) : [], [joined]);
}
