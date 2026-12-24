import { cp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import type { RegistryRef } from "./release-notes";

/**
 * "On npm for now" (invariant 468). When a version from Paseo's plugin list turns out bad, the installer goes back to the
 * old one through npm, because the plugin list only has the new one. It writes catalog-home.json so that copy still
 * belongs to the plugin list: it's offered only versions the list has reviewed, newer than the one that failed. A copy
 * the developer moved to npm has no such file, until they choose "Reviewed versions only": then `followCatalog` writes the
 * same mark, with nothing refused. Otherwise only server/update-watchdog.mjs writes it.
 */
export type CatalogHome = { registry: RegistryRef; /** The version put on npm, and its hash. */ version: string; integrity: string; /** The version that failed. */ refused: string | null; at: number };

/** The same names as in server/update-watchdog.mjs, which can't import TypeScript (tests/registry-updates.test.ts compares them). */
export const SETTINGS_COPY = "plugin-settings.before-switch", SWITCH_PENDING = "switch-pending.json", CATALOG_HOME = "catalog-home.json";

export async function readCatalogHome(directory: string): Promise<CatalogHome | null> {
  const h = await readFile(join(directory, CATALOG_HOME), "utf8").then(t => JSON.parse(t) as Partial<CatalogHome> | null, () => null);
  return h && typeof h.registry?.url === "string" && typeof h.registry.id === "string" && typeof h.version === "string" && typeof h.integrity === "string"
    ? { registry: h.registry, version: h.version, integrity: h.integrity, refused: typeof h.refused === "string" ? h.refused : null, at: Number(h.at) || 0 } : null;
}
/** Follow-up's own entry on Paseo's plugin list: the list Paseo itself uses by default on this host. */
export const defaultCatalog = (env: Record<string, string | undefined> = process.env): RegistryRef => ({ url: (env.PASEO_PLUGIN_REGISTRY || "https://plugins.paseo.sh").replace(/\/+$/, ""), id: "tomgrin10/follow-up" });

/** "Reviewed versions only" on an npm copy: from now on it asks the list, and the next newer reviewed version installs from it. */
export async function followCatalog(directory: string, me: { path: string | null; version: string }, registry = defaultCatalog()): Promise<void> {
  const at = me.path?.lastIndexOf("/node_modules/") ?? -1;
  const lock = at < 0 ? null : await readFile(join(me.path!.slice(0, at), "package-lock.json"), "utf8").then(t => JSON.parse(t) as { packages?: Record<string, { integrity?: string }> }, () => null);
  const integrity = lock?.packages?.["node_modules/paseo-follow-up"]?.integrity;
  if (!integrity) throw new Error("Paseo has no record of the installed file, so Follow-up couldn't go back to it later. Nothing changed.");
  await writeFileAtomic(join(directory, CATALOG_HOME), JSON.stringify({ registry, version: me.version, integrity, refused: null, at: Date.now() } satisfies CatalogHome));
}
export const dropCatalogHome = (directory: string) => rm(join(directory, CATALOG_HOME), { force: true });

/**
 * A reinstall that stopped between Paseo's remove (which deletes the plugin's settings) and its end: the settings kept
 * beforehand go back where Paseo has none. Returns whether there was a copy to put back.
 */
export async function finishSwitch(directory: string, settingsDir: string): Promise<boolean> {
  const there = (path: string) => stat(path).then(() => true, () => false);
  if (!await there(join(directory, SWITCH_PENDING))) return false;
  const copy = join(directory, SETTINGS_COPY);
  const restore = await there(copy);
  // Only what is missing: a setting saved since is newer than the copy.
  if (restore) await cp(copy, settingsDir, { recursive: true, preserveTimestamps: true, force: false, errorOnExist: false });
  await rm(join(directory, SWITCH_PENDING), { force: true });
  return restore;
}
