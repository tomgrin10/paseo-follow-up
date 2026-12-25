import { useRef } from "react";
import { View } from "react-native";
import { Icon, SettingsAction, SettingsCard, SettingsSection, copyText } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoutedRpc } from "./fleet";
import { Text, Pressable } from "./text";
import { Button, errorText, text, type Theme } from "./kit";
import { useText } from "./i18n";
import { Spinner } from "./motion";
import { readable } from "./theme";
import { notice } from "./toast-store";
import { openLinkQuietly } from "./open-link";
import { copy } from "./slack-settings";
import { githubSignInRpc } from "../shared/contracts";
import { GITHUB_CLI_URL } from "../shared/github-setup";
import { GITHUB_DEVICE_URL, type GithubSignInView } from "../shared/github-signin";

const KEY = ["follow-up", "github-signin"] as const;
/** While the login is looked at, while GitHub is asked, and while a gh installed or signed in elsewhere is waited for. */
const LOOKING_MS = 500, SOON_MS = 1_500, IDLE_MS = 5_000;

/** The login on this computer, read by Connections' section and by the row on Pull requests that leads to it. */
function useSignIn() {
  const call = useRoutedRpc(githubSignInRpc);
  const read = useQuery({
    queryKey: KEY, staleTime: 0, retry: false, refetchOnWindowFocus: true, queryFn: () => call({ action: "read" }),
    refetchInterval: q => {
      const v = q.state.data as GithubSignInView | undefined;
      return !v ? false : v.looking ? LOOKING_MS : v.step?.state === "code" || v.step?.state === "starting" ? SOON_MS : v.login === "missing" || v.login === "signed-out" ? IDLE_MS : false;
    },
  });
  return { call, read };
}

/** Settings → Pull requests, while no GitHub login works: one row to where that is fixed (Connections). */
export function GithubSignInLink({ open }: { open: () => void }) {
  const tr = useText();
  const login = (useSignIn().read.data as GithubSignInView | undefined)?.login;
  if (!login || login === "on") return null;
  return <SettingsSection title={tr("githubSignIn.section")}>
    <SettingsCard><SettingsAction label={tr("githubSignIn.off")} hint={tr("githubSignIn.offHint")} actionLabel={tr("githubSignIn.openConnections")} onPress={open} /></SettingsCard>
  </SettingsSection>;
}

/**
 * Settings → Connections → GitHub (docs/prs.md#signing-in-from-settings). Drawn only while this computer has no
 * GitHub login that works: one row, then the one-time code, then a tick. Nothing runs before Sign in is pressed.
 */
export function GithubSignIn({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const { call, read } = useSignIn(); const cache = useQueryClient();
  const act = useMutation({ mutationFn: (action: "check" | "start" | "cancel") => call({ action }), onSuccess: v => cache.setQueryData(KEY, v), onError: e => notice(errorText(e)) });
  const v = read.data;
  // Signed in while this page was open, here or in a terminal: say so once instead of vanishing.
  const wasOff = useRef(false);
  if (v?.login && v.login !== "on") wasOff.current = true;
  if (read.error && !v) return <SettingsSection title={tr("githubSignIn.section")}><SettingsCard><SettingsAction label={tr("githubSignIn.readFailed")} hint={errorText(read.error)} actionLabel={tr("githubSignIn.again")} onPress={() => void read.refetch()} /></SettingsCard></SettingsSection>;
  if (!v?.login || v.login === "on" && v.step?.state !== "done" && !wasOff.current) return null;
  const computer = v.computer ?? tr("githubSignIn.thisComputer");
  const step = v.step, pad = { paddingHorizontal: compact ? 16 : 14, paddingVertical: compact ? 14 : 12 } as const;
  const starting = step?.state === "starting" || act.isPending && act.variables === "start";
  const start = () => act.mutate("start");

  /** One state: what is so, what to do about it, and its button. */
  const row = (id: string, title: string, hint: string, look: { icon: string; color: string } | null, button: { title: string; press: () => void; icon?: string; primary?: boolean } | null, more?: { title: string; press: () => void }) =>
    <View testID={`github-${id}`} style={[pad, { flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 12 }]}>
      <View style={{ flexDirection: "row", gap: 10, flex: compact ? undefined : 1, minWidth: 0 }}>
        {look && <View style={{ flexShrink: 0, paddingTop: 2 }}><Icon name={look.icon as "CircleCheck"} size={16} color={readable(look.color, c)} /></View>}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}><Text style={t.label}>{title}</Text><Text style={t.meta}>{hint}</Text></View>
      </View>
      {button && <View style={{ flexDirection: "row", gap: 8, flexShrink: 0 }}>
        {more && <Button theme={theme} compact={compact} title={more.title} loading={act.isPending || v.looking} onPress={more.press} />}
        <Button theme={theme} compact={compact} kind={button.primary === false ? "secondary" : "primary"} icon={button.icon as "ExternalLink" | undefined} title={button.title} loading={act.isPending && button.press === start} onPress={button.press} testID="github-action" />
      </View>}
    </View>;
  const trouble = { icon: "TriangleAlert", color: c.statusWarning };
  const again = { title: tr("githubSignIn.again"), press: start };

  const body = () => {
    if (starting) return <View testID="github-starting" style={[pad, { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 56 }]}><Spinner color={c.foregroundMuted} size={14} label={tr("githubSignIn.starting")} /><Text style={t.meta}>{tr("githubSignIn.starting")}</Text></View>;
    if (step?.state === "code" && step.code) return <Code theme={theme} compact={compact} code={step.code} minutes={step.minutes ?? 1} computer={computer} pad={pad} busy={act.isPending} cancel={() => act.mutate("cancel")} />;
    if (step?.state === "done" || v.login === "on") return row("done", step?.login ? tr("githubSignIn.doneAs", { login: step.login }) : tr("githubSignIn.done"), tr("githubSignIn.doneHint"), { icon: "CircleCheck", color: c.statusSuccess }, null);
    if (v.login === "missing") return row("missing", tr("githubSignIn.missing"), tr("githubSignIn.missingHint", { computer }), null, { title: tr("githubSignIn.install"), icon: "ExternalLink", press: () => openLinkQuietly(GITHUB_CLI_URL) }, { title: tr("githubSignIn.check"), press: () => act.mutate("check") });
    if (v.login === "variable") return row("variable", tr("githubSignIn.variable"), tr("githubSignIn.variableHint", { computer }), trouble, null);
    if (step?.state === "expired") return row("expired", tr("githubSignIn.expired"), tr("githubSignIn.expiredHint"), trouble, again);
    if (step?.state === "denied") return row("denied", tr("githubSignIn.denied"), tr("githubSignIn.deniedHint"), trouble, again);
    if (step?.state === "offline") return row("offline", tr("githubSignIn.offline"), tr("githubSignIn.offlineHint", { computer }), trouble, again);
    if (step?.state === "failed") return row("failed", tr("githubSignIn.failed"), step.why ? tr("githubSignIn.failedHint", { why: step.why }) : tr("githubSignIn.failedQuiet"), trouble, again);
    if (v.login === "refused") return row("refused", tr("githubSignIn.refused"), tr("githubSignIn.refusedHint"), trouble, { title: tr("githubSignIn.action"), press: start });
    return row("signed-out", tr("githubSignIn.signedOut"), tr("githubSignIn.signedOutHint"), null, { title: tr("githubSignIn.action"), press: start });
  };
  return <SettingsSection title={tr("githubSignIn.section")}><SettingsCard testID="github-signin"><View accessibilityLiveRegion="polite">{body()}</View></SettingsCard></SettingsSection>;
}

/** The one-time code: copied and taken to GitHub in one press, with the address beside it for another device. */
function Code({ theme, compact, code, minutes, computer, pad, busy, cancel }: { theme: Theme; compact: boolean; code: string; minutes: number; computer: string; pad: object; busy: boolean; cancel: () => void }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact);
  const go = () => { void copyText(code).catch(() => notice(tr("githubSignIn.copyFailed"))); openLinkQuietly(GITHUB_DEVICE_URL); };
  const waiting = tr("githubSignIn.waiting");
  return <View testID="github-code-step" style={[pad, { gap: 12 }]}>
    <Text style={t.label}>{tr("githubSignIn.enter")}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
      <Text selectable accessibilityLabel={code.split("").join(" ")} testID="github-code" style={{ fontFamily: "monospace", fontSize: 28, lineHeight: 36, letterSpacing: 4, fontWeight: "700", color: c.foreground }}>{code}</Text>
      <Button theme={theme} compact={compact} icon="Copy" title={tr("slack.setup.copy")} onPress={() => copy(tr, code)} />
    </View>
    <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 10 : 12 }}>
      <View testID="github-open"><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title={tr("githubSignIn.open")} onPress={go} /></View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Spinner color={c.foregroundMuted} size={12} label={waiting} /><Text style={t.meta}>{waiting}</Text></View>
    </View>
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 4 }}>
        <Text style={t.meta}>{tr("githubSignIn.orOpen")}</Text>
        <Pressable accessibilityRole="link" onPress={() => openLinkQuietly(GITHUB_DEVICE_URL)} hitSlop={compact ? 12 : 6}><Text style={[t.meta, { color: readable(c.accent, c), textDecorationLine: "underline" }]}>{GITHUB_DEVICE_URL.replace("https://", "")}</Text></Pressable>
      </View>
      <Text style={t.meta}>{tr("githubSignIn.minutes", { count: minutes })}</Text>
    </View>
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12, gap: 6 }} testID="github-access">
      <Text style={t.meta}>{tr("githubSignIn.access")}</Text>
      <Text style={t.meta}>{tr("githubSignIn.where", { computer })}</Text>
    </View>
    <View style={{ flexDirection: "row" }}><Button theme={theme} compact={compact} title={tr("githubSignIn.cancel")} disabled={busy} onPress={cancel} /></View>
  </View>;
}
