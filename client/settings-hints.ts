import { featureLabel, roleDescription, settingLabel } from "./setting-labels";
import { SETTINGS_INDEX } from "../shared/settings-index.mjs";
import { withHints, type HintRef, type IndexEntry, type SettingEntry } from "../shared/settings-search.mjs";
import { ROLE_INFO } from "../shared/agent-settings";
import { translatorLocale, type TextKey, type Tr } from "../shared/i18n";

/**
 * Settings search's hints, read from the one copy the client ships (invariant 1130, `settings-help-text-ships-once`).
 * The generated index names where each hint lives (`hintRef`) instead of holding its words, so a help text is in the
 * compiled client once: in the text layer (shared/text/settings.ts) or the registry the screen draws it from. Read in
 * the developer's language, so a translated screen is searched in its own words.
 */

/** The tables a hint can live in (TABLES in scripts/settings-index.mjs). */
const TABLES: Record<string, Record<string, Record<string, unknown>>> = { ROLE_INFO };

export function hintText(ref: HintRef, tr: Tr): string | null {
  if ("t" in ref) {
    // A placeholder holds its literal value, or a reference to a translated one (read in the same language).
    const vars = ref.vars && Object.fromEntries(Object.entries(ref.vars).map(([name, v]) => [name, typeof v === "string" ? v : hintText(v, tr) ?? ""]));
    return tr(ref.t as TextKey, vars) || null;
  }
  if ("feature" in ref) return featureLabel(tr, ref.feature, "does") || null;
  const value = TABLES[ref.table]?.[ref.row]?.[ref.field];
  return typeof value === "string" ? ref.table === "ROLE_INFO" && ref.field === "does" ? roleDescription(tr, ref.row, value) : settingLabel(tr, value) : null;
}

function localizedIndex(entries: readonly IndexEntry[], tr: Tr): SettingEntry[] {
  const rows = withHints([...entries], ref => hintText(ref, tr));
  if (translatorLocale(tr) !== "zh-TW") return rows;
  return rows.map(e => {
    const label = settingLabel(tr, e.label);
    return { ...e, label, section: e.section ? settingLabel(tr, e.section) : e.section, options: e.options.map(o => settingLabel(tr, o)),
      also: label === e.label ? e.also : [...(e.also ?? []), e.label] };
  });
}
const built = new WeakMap<Tr, SettingEntry[]>();
/** Every setting with its hint in `tr`'s language; one array per translator, so search's prepared tokens are kept. */
export function settingsIndex(tr: Tr): SettingEntry[] {
  let index = built.get(tr);
  if (!index) built.set(tr, index = localizedIndex(SETTINGS_INDEX, tr));
  return index;
}

/** One entry with its hint, by id (a gear's link to its setting), without building the whole index. */
export function settingEntry(id: string, tr: Tr): SettingEntry | null {
  const entry: IndexEntry | undefined = SETTINGS_INDEX.find(e => e.id === id);
  return entry ? localizedIndex([entry], tr)[0] : null;
}
