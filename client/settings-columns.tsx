import { createContext, useContext, type ReactNode } from "react";
import { View } from "react-native";

/** How wide a column may be, and the room between two. */
export const COLUMN = 880, BETWEEN = 40;
/** Two columns from here on: each then holds a row's words and its control on one line. */
const TWO_FROM = 1240;
export const columnsIn = (room: number) => room >= TWO_FROM ? 2 : 1;

const Columns = createContext(1);
export const ColumnsProvider = Columns.Provider;

/**
 * A settings page's groups in two halves: one after the other, or side by side where the settings page has room for
 * both. The same views either way, so a window made wider or narrower keeps what is open and typed in them.
 */
export function Halves({ children: [first, second] }: { children: [ReactNode, ReactNode] }) {
  const two = useContext(Columns) > 1;
  const half = two ? { flex: 1, minWidth: 0, gap: 24 } : { gap: 24 };
  return <View style={two ? { flexDirection: "row", gap: BETWEEN, alignItems: "flex-start" } : { gap: 24 }}>
    {/* An open tip reaches down, past its group: the first half lies over the second, as one group over the next (SettingsSection). */}
    <View style={[half, { zIndex: 1 }]}>{first}</View>
    <View style={half}>{second}</View>
  </View>;
}
