import { useState } from "react";
import { View } from "react-native";
import { FloatingSurface } from "./floating-surface";
import { useText } from "./i18n";
import { focusRing, IconButton, type Theme } from "./kit";
import { MenuItemContent, menuItemRow } from "./menu-item";
import { useSubmenu } from "./submenu";
import { Pressable } from "./text";

export type SidebarChoice = { hidden: boolean; set: (hidden: boolean) => void };
const WIDTH = 264;

/** The Pull requests page's Display menu, Home's shape: what the page does with the app around it. Wide web and desktop only. */
export function PrsDisplayMenu({ theme, sidebar }: { theme: Theme; sidebar: SidebarChoice }) {
  const c = theme.colors; const tr = useText();
  const [open, setOpen] = useState(false);
  // The menu's keys (arrows, Enter, Escape), as Home's Display has them.
  const sub = useSubmenu({ on: open, width: WIDTH });
  const glyph = sidebar.hidden ? "Check" : null;
  const close = () => { setOpen(false); sub.close(); };
  return <View style={{ position: "relative", zIndex: 20 }}>
    <IconButton theme={theme} icon="Settings2" label={tr("prs.display.button")} expanded={open} color={open ? c.foreground : undefined} onPress={() => open ? close() : setOpen(true)} />
    {open && <FloatingSurface role="menu" label={tr("prs.display.button")} width={WIDTH} onClose={close} contentRef={sub.root}
      style={{ padding: 4, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 }}>
      <Pressable accessibilityRole="menuitem" aria-selected={sidebar.hidden} accessibilityState={{ selected: sidebar.hidden }} onPress={() => { close(); sidebar.set(!sidebar.hidden); }}
        style={state => ({ ...menuItemRow(false), ...focusRing(sub.keys && (state as { focused?: boolean }).focused, c, true), minHeight: 34, paddingHorizontal: 10, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
        <MenuItemContent theme={theme} touch={false} glyph={glyph} label={tr("prs.display.hideSidebar")} />
      </Pressable>
    </FloatingSurface>}
  </View>;
}
