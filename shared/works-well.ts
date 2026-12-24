import { clipText } from "./clip-text";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { parseVersion } from "./version";
import type { PluginRow } from "./send-to-paseo";
import { english, type TextKey, type Tr } from "./i18n";
import { ONBOARDING_STEPS, type OnboardingStep } from "./onboarding";

/**
 * Works well with (invariant 917, `works-well-with-is-optional`): the Paseo plugins Follow-up recommends beside it,
 * Navigator, Smart Session and MCP Proxy. Setup's last step and Settings → General show the same short list, one card per plugin
 * that isn't installed: what it adds with Follow-up, its state, and Install through Paseo's own plugin install. Pure, so
 * each state, what shows and the step's place are testable; the worker reads Paseo's plugin list.
 *
 * Follow-up works fully without them: nothing here is in Needs you, Home or a notice, and an installed plugin's card
 * leaves (once the page that installed it closes).
 */

export type Recommended = {
  /** The plugin's id in Paseo's plugin list (its manifest id). */
  id: string;
  name: string;
  /** What `paseo plugin install` and the one-click Install take: an npm package, or a plugin in Paseo's own list. */
  source: string;
  /** Where it comes from, for the approval row ("paseo-switcher from npm"). */
  from: string;
  /** Who makes it, when it isn't Follow-up's own author: said on the card. */
  by?: string;
  /** The oldest Paseo minor it runs on (0.x), when newer than Follow-up's own: an older one isn't offered it. */
  minPaseo?: number;
  /** Its owner/name in Paseo's plugin list: offered only while the version pinned there can be installed (server/listed-plugin.ts). */
  listed?: string;
  command: string;
  url: string;
  /** The plugin's own icon (its README's), and a host icon while it loads or offline. */
  image: string;
  icon: string;
  /** One line: what it adds with Follow-up, worded from its own README (a text key, invariant 473). */
  lineKey: TextKey;
};

export const WORKS_WELL: readonly Recommended[] = [
  {
    id: "paseo-switcher", name: "Navigator", source: "npm:paseo-switcher", from: "paseo-switcher from npm",
    command: "paseo plugin install npm:paseo-switcher", url: "https://github.com/tomgrin10/paseo-switcher",
    image: "https://raw.githubusercontent.com/tomgrin10/paseo-switcher/main/assets/icon.png", icon: "History",
    lineKey: "onboarding.worksWell.navigatorLine",
  },
  {
    id: "smart-session", name: "Smart Session", source: "npm:paseo-smart-session", from: "paseo-smart-session from npm",
    command: "paseo plugin install npm:paseo-smart-session", url: "https://github.com/tomgrin10/paseo-smart-session",
    image: "https://raw.githubusercontent.com/tomgrin10/paseo-smart-session/main/assets/icon.png", icon: "Gauge",
    lineKey: "onboarding.worksWell.smartSessionLine",
  },
  {
    // The reviewed copy in Paseo's plugin list (a pinned git commit, no npm package). A fork keeps the id, so it counts.
    id: "paseo-mcp-proxy", name: "MCP Proxy", source: "plugins.paseo.sh/lerenn/mcp-proxy", from: "lerenn/mcp-proxy from Paseo's plugin list", by: "lerenn", minPaseo: 17, listed: "lerenn/mcp-proxy",
    command: "paseo plugin install plugins.paseo.sh/lerenn/mcp-proxy", url: "https://github.com/lerenn/paseo-mcp-proxy",
    image: "https://raw.githubusercontent.com/lerenn/paseo-mcp-proxy/main/assets/icon.png", icon: "Plug",
    lineKey: "onboarding.worksWell.mcpProxyLine",
  },
];
export const WORKS_WELL_IDS = WORKS_WELL.map(p => p.id) as [string, ...string[]];
export const recommendedById = (id: string) => WORKS_WELL.find(p => p.id === id) ?? null;

/**
 * - `absent`: not installed on this Paseo (Install).
 * - `installing`: Follow-up's one-click install is running.
 * - `installed`: in Paseo's plugin list, on or off (Paseo's own plugin settings manage it from there).
 * - `unknown`: Paseo's plugin list couldn't be read (never read as absent).
 */
export const WORKS_STATES = ["absent", "installing", "installed", "unknown"] as const;
export type WorksState = typeof WORKS_STATES[number];

export const worksWellViewSchema = lazySchema(() => z.object({
  plugins: z.array(z.object({
    id: z.string(), name: z.string(), line: z.string(), state: z.enum(WORKS_STATES),
    /** What Paseo said when the last install failed. */
    detail: z.string().max(300).nullable(),
  })),
  /** Whether this Paseo can install a plugin for Follow-up (the one-click Install); else the command. */
  canInstall: z.boolean(),
  /** A plugin isn't listed yet because its version in Paseo's list is still being checked: an open list reads again soon. */
  checking: z.boolean().optional(),
  checkedAt: z.string(),
}));
export type WorksWellView = z.infer<typeof worksWellViewSchema>;
export type WorksWellPlugin = WorksWellView["plugins"][number];

const clip = (s: string) => clipText(s.replace(/\s+/g, " ").trim(), 240);

/** Whether this Paseo is new enough for the plugin; one whose version isn't known is asked anyway (its install says why). */
export function runsOn(p: Pick<Recommended, "minPaseo">, paseo: string | null | undefined): boolean {
  const v = parseVersion(paseo ?? "");
  return !p.minPaseo || !v || v.major > 0 || v.minor >= p.minPaseo;
}

/** The view from what the worker read. `rows` null: the list couldn't be read (unknown). A running install wins. */
export function worksWellState(input: { rows: readonly PluginRow[] | null; installing: ReadonlySet<string>; errors: Readonly<Record<string, string>>; canInstall: boolean; now: number; paseo?: string | null; builds?: (slug: string) => boolean | null; busy?: (slug: string) => boolean }): WorksWellView {
  // One that isn't installed is offered only once its listed version is known to install; an installed one is itself.
  const offered = (p: Recommended) => runsOn(p, input.paseo) && (!p.listed || input.builds?.(p.listed) === true || input.installing.has(p.id) || !!input.rows?.some(r => r.id === p.id));
  const checking = WORKS_WELL.some(p => p.listed && !offered(p) && runsOn(p, input.paseo) && input.busy?.(p.listed));
  return {
    ...checking ? { checking } : {}, canInstall: input.canInstall, checkedAt: new Date(input.now).toISOString(),
    plugins: WORKS_WELL.filter(offered).map(p => {
      const state: WorksState = input.installing.has(p.id) ? "installing" : !input.rows ? "unknown" : input.rows.some(r => r.id === p.id) ? "installed" : "absent";
      const error = state === "absent" ? input.errors[p.id] : undefined;
      // The view is the agent's too: its words in English (agent text stays English, docs/translations.md).
      return { id: p.id, name: p.name, line: english(p.lineKey), state, detail: error ? clip(error) : null };
    }),
  };
}

/**
 * The cards to show: every plugin that isn't installed, plus one this page installed (`installedHere`), so the click's
 * result reads "Installed" until the page closes. A plugin already installed when the page opened never shows.
 */
export function worksWellCards(view: WorksWellView | null | undefined, installedHere: ReadonlySet<string> = new Set()): WorksWellPlugin[] {
  return (view?.plugins ?? []).filter(p => p.state !== "installed" || installedHere.has(p.id));
}

/** Setup shows its Works well with step unless every recommended plugin is known to be installed. */
export const worksWellStepShown = (view: WorksWellView | null | undefined): boolean => !view?.plugins || view.plugins.some(p => p.state !== "installed");

/** The status line under a card, plainly; none for a plain absent one (every card shown is not installed). */
export function worksWellLine(p: Pick<WorksWellPlugin, "state" | "detail">, t: Tr = english): { tone: "success" | "warning" | "muted"; text: string } | null {
  switch (p.state) {
    case "installed": return { tone: "success", text: t("onboarding.worksWell.installed") };
    case "installing": return { tone: "muted", text: t("onboarding.worksWell.installing") };
    case "unknown": return { tone: "muted", text: t("onboarding.worksWell.unknown") };
    case "absent": return p.detail ? { tone: "warning", text: t("onboarding.worksWell.failed", { error: p.detail }) } : null;
    // A reply this version doesn't know (an older worker mid-update): never a crash.
    default: return { tone: "muted", text: t("onboarding.worksWell.installing") };
  }
}

/**
 * Setup's steps for this host: the last one, Works well with, only while a recommended plugin isn't installed
 * (`worksWellStepShown`; every-setup-step-has-something-to-do), or `keepWorks` once the developer was on it with one
 * missing, so installing the last one keeps its Installed result on screen. A saved `works` step whose page is gone
 * resumes on the page before it.
 */
export function setupSteps(view: WorksWellView | null | undefined, keepWorks = false): readonly OnboardingStep[] {
  return keepWorks || worksWellStepShown(view) ? ONBOARDING_STEPS : ONBOARDING_STEPS.filter(s => s !== "works");
}

/** Reads in a row that may come back `unknown` before the list stops asking (a slow first read fills in on the next). */
export const UNKNOWN_RETRIES = 5;

/**
 * Whether the open list reads again soon: while an install it started runs, and a few times while Paseo's plugin list
 * reads `unknown` (`unknownReads` in a row so far) or a listed version is being checked. Never for the idle view (invariant 18).
 */
export function worksWellPolls(view: WorksWellView | null | undefined, unknownReads: number): boolean {
  const plugins = view?.plugins ?? [];
  return plugins.some(p => p.state === "installing") || (!!view?.checking && unknownReads < UNKNOWN_RETRIES) || (plugins.some(p => p.state === "unknown") && unknownReads < UNKNOWN_RETRIES);
}
export const stepOn = (steps: readonly OnboardingStep[], saved: OnboardingStep): OnboardingStep => steps.includes(saved) ? saved : steps[steps.length - 1];
