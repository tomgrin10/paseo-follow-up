// Types for shared/settings-index.mjs, which scripts/settings-index.mjs builds (not committed).
import type { SettingEntry } from "./settings-search.mjs";
export const SETTINGS_INDEX_CATEGORIES: readonly { id: string; title: string }[];
export const SETTINGS_INDEX: readonly SettingEntry[];
