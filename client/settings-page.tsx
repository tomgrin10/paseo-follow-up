import { useState, type ReactNode } from "react";
import { View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useFirstWidth } from "./first-width";
import { ScrollView } from "./keyboard";
import { Button, bottomInset, focusRing, space, text, type Theme } from "./kit";
import { BETWEEN, COLUMN, ColumnsProvider, columnsIn } from "./settings-columns";
import { Row, RowsCard } from "./settings-rows";
import { Pressable, Text } from "./text";
import { useText } from "./i18n";
import { SETTINGS_CATEGORIES, categoryTitle, type SettingsCategory } from "../shared/settings-nav";

/** The list of pages, and the space around the open one. */
const LIST = 248, PAD = 40;

/** What the search hands its page: its field, its results while it has words, and the page itself (hidden meanwhile). */
export type SearchParts = { searching: boolean; field: ReactNode; results: ReactNode; body: ReactNode };

/**
 * Settings on a page of their own. A computer: search and the pages on the left, the open page on the right, in two
 * columns where there is room for both (`Halves`). A phone:
 * the list with the search on top, then a page under its back row. Which host they are for, and the switch to another,
 * is Paseo's own header (on every plugin screen since 0.15).
 */
export function SettingsFrame({ theme, compact, category, list, line, onPick, searching, field, results, body }: SearchParts & {
  theme: Theme; compact: boolean; category: SettingsCategory; /** A phone's list of pages is up. */ list: boolean; line: string | null; onPick: (id: SettingsCategory) => void;
}) {
  const c = theme.colors; const tr = useText();
  const [width, setWidth] = useState(0), box = useFirstWidth(compact ? 1 : width, setWidth);
  const columns = columnsIn(width - LIST - PAD * 2);
  if (compact) return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ padding: space(true).gutter, paddingTop: 4, gap: 12, ...bottomInset(true, 28) }}>
    {list && field}{results}{body}
  </ScrollView>;
  return <View ref={box} testID="follow-up-settings-page" onLayout={e => setWidth(e.nativeEvent.layout.width)} style={{ flex: 1, flexDirection: "row", backgroundColor: c.surface0 }}>
    <ScrollView style={{ width: LIST, flexGrow: 0, flexShrink: 0, borderRightWidth: 1, borderRightColor: c.border }} contentContainerStyle={{ paddingVertical: 20, paddingHorizontal: 12, gap: 14 }}>
      {field}
      <View {...({ role: "navigation" } as object)} accessibilityLabel={tr("app.index.followUpSettings")} style={{ gap: 2 }}>
        {SETTINGS_CATEGORIES.map(cat => {
          const on = !searching && cat.id === category, color = on ? c.foreground : c.foregroundMuted;
          return <Pressable key={cat.id} testID={`follow-up-settings-${cat.id}`} accessibilityRole="button" accessibilityLabel={cat.title} aria-current={on ? "page" : undefined} onPress={() => onPick(cat.id)}
            style={(s: { pressed: boolean; hovered?: boolean; focused?: boolean }) => ({ ...focusRing(s.focused, c), flexDirection: "row", alignItems: "center", gap: 10, minHeight: 34, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7,
              backgroundColor: on ? c.surface2 : s.hovered ? c.surface1 : "transparent" })}>
            <Icon name={cat.icon} size={15} color={color} />
            <Text style={{ flex: 1, color, fontSize: 14, lineHeight: 19, fontWeight: on ? "600" : "400" }}>{cat.title}</Text>
          </Pressable>;
        })}
      </View>
    </ScrollView>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: PAD, paddingTop: 28, paddingBottom: 56 }}>
      <View style={{ width: "100%", maxWidth: columns > 1 ? COLUMN * 2 + BETWEEN : 760, gap: 22 }}>
        {searching ? <View style={{ maxWidth: COLUMN }}>{results}</View> : <View style={{ gap: 3 }}>
          <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 22, lineHeight: 28, fontWeight: "600" }}>{categoryTitle(category)}</Text>
          {!!line && <Text style={text(c, false).meta}>{line}</Text>}
        </View>}
        <ColumnsProvider value={columns}>{body}</ColumnsProvider>
      </View>
    </ScrollView>
  </View>;
}

/** Follow-up's settings on Paseo's plugin page: the way to their own page. Version and updates beside it are Paseo's. */
export function SettingsDoor({ theme, layout, open }: PluginSurfaceProps & { open: () => void }) {
  const tr = useText(); const look = { theme, compact: layout.compact };
  // Paseo puts its own "Details" right under a plugin's settings.
  return <View style={{ paddingBottom: 20 }}><RowsCard theme={theme}>
    <Row {...look} wide title={tr("settings.navigation.ownPage")} controls={<Button {...look} kind="primary" title={tr("settings.navigation.open")} onPress={open} />} />
  </RowsCard></View>;
}
