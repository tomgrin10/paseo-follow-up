import { NEW_NAME } from "../shared/new-name";
import tw from "../shared/setting-labels.zh-TW.json";
import { translatorLocale, type Tr } from "../shared/i18n";
import { featureById } from "../shared/features.mjs";

/** Registry labels and descriptions have their English source in the worker's registry.
 * Use stable ids for feature switches and roles. Never run this over user messages or arbitrary screen content. */
const registry = (tr: Tr) => translatorLocale(tr) === "zh-TW" ? tw : undefined;
export function featureLabel(tr: Tr, id: string, field: "label" | "does" | "off"): string {
  const table = registry(tr)?.features;
  return table && Object.hasOwn(table, id) ? table[id as keyof typeof table][field] : featureById(id)?.[field] ?? "";
}
export function roleDescription(tr: Tr, role: string, fallback: string): string {
  const table = registry(tr)?.roles;
  return table && Object.hasOwn(table, role) ? table[role as keyof typeof table] : fallback;
}
/** Only the discovery error supplied by the host. Keep the diagnostic suffix verbatim. */
export function sourceError(tr: Tr, text: string): string {
  if (!registry(tr)) return text;
  const prefix = /^(?:mcpproxy couldn't list its servers|Couldn't list your MCP servers): /.exec(text);
  return prefix ? "無法列出 MCP 伺服器。原始錯誤訊息：" + text.slice(prefix[0].length) : text;
}
export function settingLabel(tr: Tr, text: string): string {
  const labels = registry(tr)?.labels;
  if (!labels) return text;
  if (Object.hasOwn(labels, text)) return labels[text as keyof typeof labels];
  const reset = /^(Everything back to|Back to the recommended) (.+?)(?:, with the default |, )(limits and schedule|limits|permissions)(?: too)?\.$/.exec(text);
  if (reset) {
    const item = reset[3] === "limits" ? "用量限制" : reset[3] === "permissions" ? "權限" : "用量限制和排程";
    return "將模型重設為 " + reset[2].replace(", newest Opus", " 最新版 Opus").replace(", hourly", "（每小時）") + "，並還原預設的" + item + "。";
  }
  const unavailable = /^(.+) isn't available here, so (this won't run|the Assistant can't start)\.$/.exec(text);
  if (unavailable) return unavailable[1] + (unavailable[2] === "this won't run" ? " 目前無法使用，因此這項工作無法執行。" : " 目前無法使用，因此無法啟動助理。");
  if (text.startsWith("A row at the top of the sidebar that opens " + NEW_NAME + ".")) {
    const suffix = text.match(/Home(?:, under (.+?))? and in (.+)\.$/);
    return "在側邊欄頂端顯示「派工」。關閉後仍可從首頁" + (suffix ? "或使用「" + [suffix[1], suffix[2]].filter(Boolean).join("」或「") + "」" : "") + "開啟。";
  }
  const owner = /^Repositories under (.+)\. A repository's own pick wins\.$/.exec(text);
  if (owner) return owner[1] + " 名下的儲存庫。若已為個別儲存庫指定工作流程，會優先使用該設定。";
  return text;
}
/** Only the generated status lines used for the tabs and workflow summaries. */
export function settingSummary(tr: Tr, line: string): string {
  if (!registry(tr)) return line;
  return line.split(" · ").map(s => settingLabel(tr, s)
    .replace(/^(\d+) repositor(?:y|ies)$/, "$1 個儲存庫")
    .replace(/^(\d+) exceptions?$/, "$1 個例外")
    .replace(/^(\d+) actions? shown$/, "顯示 $1 個動作")
    .replace(/^(\d+) team rules?$/, "$1 條團隊規則")
    .replace(/^(\d+) bases?$/, "$1 個基準分支")).join(" · ");
}
