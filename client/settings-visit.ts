import { useEffect, useState } from "react";
import { hasSavedCategory, localViewStorage, readCategory, writeCategory, type SettingsCategory } from "../shared/settings-nav";

/**
 * Which settings page is open. A link names its page in the address (`page`, and `n`, new for every press), and Paseo
 * keeps that address when the host is switched in its header or the app is loaded again. So a link counts once: what was
 * picked after it stays, on the other host's own copy of Follow-up too (the copies share `globalThis`), and after a reload.
 */
type Visit = { link: string; /** Picked, or the link's; null: the last one this device showed. */ page: SettingsCategory | null; /** A phone's list of pages. */ list?: boolean };
const shared = globalThis as { __followUpSettingsVisit?: Visit };
const SEEN = "follow-up.settings.visit";

/** Where a page opened by this link starts: where that same visit already is, else on the link's page, else the last one. */
export function arrive(asked: SettingsCategory | null, n: string | undefined): Visit & { fresh?: boolean } {
  const link = `${asked ?? ""}|${n ?? ""}`;
  if (shared.__followUpSettingsVisit?.link === link) return shared.__followUpSettingsVisit;
  return asked && !(n && localViewStorage.get(SEEN) === link) ? { link, page: asked, fresh: true } : { link, page: null };
}
export function keepVisit(v: Visit) {
  shared.__followUpSettingsVisit = { link: v.link, page: v.page, list: v.list };
  if (!v.link.endsWith("|")) localViewStorage.set(SEEN, v.link);
}

export function useSettingsPage(asked: SettingsCategory | null, n: string | undefined) {
  const link = `${asked ?? ""}|${n ?? ""}`;
  const [at, setAt] = useState(() => arrive(asked, n));
  const now = at.link === link ? at : arrive(asked, n);
  useEffect(() => { setAt(now); keepVisit(now); if (now.page && readCategory() !== now.page) writeCategory(now.page); }, [link]);
  const go = (v: Visit) => { setAt(v); keepVisit(v); };
  return {
    category: now.page ?? readCategory(),
    /** A phone starts on the list until a page was ever opened on it. */
    list: now.list ?? !(now.page || hasSavedCategory()),
    /** This visit came by a link to a page: what was typed in the search before makes room for it. */
    fresh: now.fresh ? link : null,
    pick: (page: SettingsCategory) => { go({ link, page }); writeCategory(page); },
    toList: () => go({ link, page: now.page, list: true }),
  };
}
