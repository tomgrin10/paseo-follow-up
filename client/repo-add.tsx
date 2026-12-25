import { useState } from "react";
import { useText } from "./i18n";
import { Icon } from "@getpaseo/plugin/client/ui";
import { FoldButton, useFold } from "./fold";
import { Field } from "./field";
import { usePagedList } from "./paged-list";
import { SubmitScope, text, type Theme } from "./kit";
import { SubBody } from "./settings-rows";
import { Pressable, Text } from "./text";
import { View } from "react-native";
import { isRepo } from "../shared/forge";

/**
 * The last row of a list that shows only the repositories set differently (Settings → Pull requests): it opens to a
 * search over the others, a page at a time, and a press picks one. `typed`: takes a repository Follow-up hasn't seen,
 * and says why what was typed can't be used (Enter then picks nothing; a press on a match still does).
 */
export function RepoAdd({ theme, compact, id, label, repos, onPick, typed }: { theme: Theme; compact: boolean; id: string; label: string; repos: readonly string[]; onPick: (repo: string) => void; typed?: (repo: string) => string | null }) {
  const c = theme.colors; const t = text(c, compact); const tr = useText(); const look = { theme, compact };
  const { open, toggle } = useFold(id, false);
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = repos.filter(r => words.every(w => r.toLowerCase().includes(w)));
  // A word that finds something is a search; a whole name, or one that finds nothing, is a repository to take or refuse.
  const own = typed && q.trim() && !repos.includes(q.trim()) && (isRepo(q.trim()) || !found.length) ? q.trim() : null;
  const problem = own ? typed!(own) : null;
  const rows = own && !problem ? [...found, own] : found;
  const page = usePagedList({ items: rows, resetKey: q, size: 8, theme, compact, noun: "repositories" });
  const pick = (repo: string) => { setQ(""); toggle(); onPick(repo); };
  return <View style={{ borderTopWidth: 1, borderTopColor: c.border }}>
    <FoldButton open={open} onToggle={toggle} label={label} theme={theme} chevron="end"
      style={(hovered, pressed) => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: compact ? 14 : 16, paddingVertical: 10, backgroundColor: pressed || hovered ? c.surface2 : "transparent" })}>
      <Icon name="Plus" size={14} color={c.foregroundMuted} />
      <Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{label}</Text>
    </FoldButton>
    {open && <SubBody {...look}>
      <SubmitScope enabled={rows.length === 1 && !problem} onSubmit={() => pick(rows[0]!)}>
        <Field accessibilityLabel={tr("settings.repos.search")} value={q} onChangeText={setQ} placeholder={tr("settings.repos.search")} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false}
          style={{ minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }} />
      </SubmitScope>
      {(problem || !rows.length) && <Text style={t.meta}>{problem ?? tr(q.trim() ? "settings.repos.noMatch" : "settings.repos.none")}</Text>}
      {rows.length > 0 && <View style={{ borderRadius: 6, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
        {page.shown.map((repo, i) => <Pressable key={repo} accessibilityRole="button" accessibilityLabel={tr("settings.repos.pick", { repo })} onPress={() => pick(repo)}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({ minHeight: compact ? 44 : 32, justifyContent: "center", paddingHorizontal: 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, backgroundColor: pressed || hovered ? c.surface2 : "transparent" })}>
          <Text numberOfLines={1} style={t.body}>{repo}</Text>
        </Pressable>)}
      </View>}
      {page.footer}
    </SubBody>}
  </View>;
}
