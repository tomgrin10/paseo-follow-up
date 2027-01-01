import { english, type Tr } from "../shared/i18n";
import { createElement, useEffect, type ComponentType } from "react";
import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { FOLLOW_UP_ICON } from "./follow-up-icon";
import { categoryOf, deviceStorage, writeCategory, type KeyValue, type SettingsCategory } from "../shared/settings-nav";

/**
 * Where Follow-up's settings live (`settings-link-lands-on-its-category`): on a page of their own, a Paseo screen like
 * Home and Pull requests, on every Paseo version. Paseo's own plugin page keeps one settings screen, the way there
 * (`SettingsDoor`, client/settings-page.tsx).
 *
 * Every link into settings goes through `open(category)`: it opens the page on that category; without one the page
 * reopens the last one this device showed.
 */
export const SETTINGS_SCREEN = "projects";
/** The settings page. */
export const OWN_SCREEN = "follow-up-settings";

/**
 * Until 2.12 Paseo drew each category as a settings screen of its own, so a bookmark may name one. Paseo answers a
 * screen nobody registered with "unavailable", and draws tabs once there are two, so only the one this page was loaded
 * at is registered. Paseo 0.23 writes /plugins/hosts/<host>/follow-up/<id>, older ones /settings/hosts/<host>/plugins/follow-up/<id>.
 */
export function oldAddress(path: string | undefined): { id: string; category: SettingsCategory } | null {
  const id = /\/plugins\/(?:hosts\/[^/]+\/)?follow-up\/([\w-]+)\/?$/.exec(path ?? "")?.[1];
  const category = id ? categoryOf(id) : null;
  return id && category ? { id, category } : null;
}

/** The same from a surface that was given no way there (a toast). Set when the screens are. */
export let openSettingsAt: (category?: string) => void = () => {};

export function createSettings(client: Pick<PluginClientContext, "addSettingsScreen" | "openScreen">, Door: ComponentType<PluginSurfaceProps>, store: KeyValue = deviceStorage, tr: Tr = english,
  path = (globalThis as { location?: { pathname?: string } }).location?.pathname) {
  /** `category` may be anything a caller passes (a press event too): only a known category counts. */
  const open = (category?: unknown) => {
    const page = categoryOf(category);
    if (page) writeCategory(page, store);
    client.openScreen({ screenId: OWN_SCREEN, params: { ...(page ? { page } : {}), n: String(Date.now()) } });
  };
  const screen = { title: tr("settings.navigation.followUp"), icon: FOLLOW_UP_ICON };
  const removers = [client.addSettingsScreen({ id: SETTINGS_SCREEN, ...screen, Component: Door })];
  const old = oldAddress(path);
  if (old) {
    // Once: Back from the page lands here again, and then this is the way there like the other one.
    let went = false;
    const Forward = (props: PluginSurfaceProps) => {
      useEffect(() => { if (!went) { went = true; open(old.category); } }, []);
      return createElement(Door, props);
    };
    removers.push(client.addSettingsScreen({ id: old.id, ...screen, Component: Forward }));
  }
  openSettingsAt = open;
  return { open, remove: () => { for (const r of removers) r(); } };
}
