// --only other-plugin-card (#683, invariant 1008): another plugin's fenced card in Follow-up's Chat section. A small
// invented plugin, written out and installed here ("Sparkline", never shipped), turns an assistant reply's
// ```sparkline fence into a card in Paseo's chat. The agent's last reply carries one. On main the Chat section draws the
// fence as a code box; with #683 it hands its body to Paseo's <AgentChat composer={false}>, which runs the other
// plugin's renderer. The main tab beside the agent's chat (1320 wide, as chat-section) and a phone's Home, light and
// dark. The same file runs on both checkouts, so a before/after pair is two runs. All data invented.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const tool = (name, detail) => ({ item: { type: "tool_call", callId: `call-${name}-${JSON.stringify(detail).length}`, name, status: "completed", error: null, detail } });
const TITLE = "Checkout latency";
const PROMPT = "ACME-530: checkout p95 is over 400 ms since the pricing change; bring it back under 300.";
const INTRO = "Checkout p95 is back under 300 ms since the price cache went in.";
const REPLY = `${INTRO}\n\n\`\`\`sparkline\np95 420 415 398 404 386 262 241 236\n\`\`\`\n\nThe drop is the day the cache shipped. I'll keep an eye on it through Friday's sale.`;

export default {
  names: ["other-plugin-card"],
  review: true,
  paseo: 20,
  init: k => { kit = k; },
  states: () => [{ key: "other-plugin-card", project: "app", title: TITLE, minute: 168, prompt: PROMPT, flag: false,
    steps: [rpc("follow.enroll", { goal: "ACME-530 Checkout p95 under 300 ms" }),
      tool("Read", { type: "read", filePath: "src/pricing/quote.ts" }), tool("Edit", { type: "edit", filePath: "src/pricing/cache.ts" }),
      msg(REPLY)] }],
  run: ctx => shots(ctx),
};

/** The invented plugin: one client entry, Paseo's externals only (react, react-native, zod, the plugin SDK). */
const PLUGIN_CLIENT = String.raw`
import { Text, View } from "react-native";
import { z } from "zod";

const FENCE = /\x60\x60\x60sparkline[^\n]*\n([\s\S]*?)\x60\x60\x60/;
const schema = z.object({ before: z.string(), after: z.string(), label: z.string(), values: z.array(z.number()) });

function Card({ item, theme }) {
  const { before, after, label, values } = item.data;
  const c = theme.colors;
  const max = Math.max(...values), min = Math.min(...values);
  const last = values[values.length - 1], first = values[0];
  return (
    <View style={{ gap: 10, paddingVertical: 4 }}>
      {before ? <Text style={{ color: c.foreground, fontSize: 14, lineHeight: 20 }}>{before}</Text> : null}
      <View testID="sparkline-card" style={{ borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, borderRadius: 10, padding: 12, gap: 8, maxWidth: 360 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{label} · last {values.length} days</Text>
          <Text style={{ color: last < first ? c.statusSuccess : c.statusDanger, fontSize: 13, fontWeight: "600" }}>{last} ms</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 4, height: 48 }}>
          {values.map((v, i) => (
            <View key={i} style={{ flex: 1, height: 8 + 40 * (v - min) / Math.max(1, max - min), borderRadius: 3,
              backgroundColor: i === values.length - 1 ? c.accent : c.foregroundMuted, opacity: i === values.length - 1 ? 1 : 0.45 }} />
          ))}
        </View>
      </View>
      {after ? <Text style={{ color: c.foreground, fontSize: 14, lineHeight: 20 }}>{after}</Text> : null}
    </View>
  );
}

export default function contribute(client) {
  const off = [
    client.addTimelineTransformer({ id: "sparkline-fence", query: { itemType: "assistant_message" }, transform: ({ item }) => {
      const m = FENCE.exec(item.text);
      if (!m) return undefined;
      const [label, ...nums] = m[1].trim().split(/\s+/);
      return { items: [{ type: "plugin", kind: "sparkline", version: 1, data: {
        before: item.text.slice(0, m.index).trim(), after: item.text.slice(m.index + m[0].length).trim(),
        label, values: nums.map(Number).filter(Number.isFinite) } }] };
    } }),
    client.addTimelineRenderer({ kind: "sparkline", version: 1, schema, Component: Card }),
  ];
  return () => off.forEach(f => f());
}
`;

async function installSparkline({ cli, home }) {
  const dir = join(home, "..", "sparkline-plugin");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "sparkline", name: "Sparkline", requirements: { paseo: ">=0.20.0" } }));
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "sparkline", version: "0.0.1", private: true, type: "module" }));
  await writeFile(join(dir, "index.client.tsx"), PLUGIN_CLIENT);
  await cli("plugin", "install", dir);
}

async function shots({ shoot, cli, home }) {
  const { PHONE, openChat, openHome } = kit;
  await installSparkline({ cli, home });
  const TAB = { width: 1320, height: 1000 };
  const chat = page => page.getByRole("button", { name: /^Chat(,|$)/ }).filter({ visible: true }).first();
  const box = page => page.locator("[data-follow-steps]").filter({ visible: true }).first();
  const settle = name => async page => {
    await chat(page).waitFor({ timeout: 60_000 });
    if ((await chat(page).getAttribute("aria-expanded")) === "false") await chat(page).click();
    // Main draws the fence's source in a code box; #683 draws the other plugin's card. Either is the settled section.
    await box(page).getByText(/p95 420 415|p95 · last/).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    const card = await box(page).getByTestId("sparkline-card").count();
    console.log(`${name}: Chat section draws ${card ? "the Sparkline card" : "the fence as a code box"}`);
    if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`);
  };
  const tab = async page => { await page.setViewportSize(TAB); await openChat(page, TITLE, PROMPT); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); };
  const homeRow = async page => { await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, TITLE); };
  for (const theme of ["light", "dark"]) {
    await shoot(`other-plugin-card-tab-${theme}`, TAB, theme, async page => { await tab(page); await settle(`other-plugin-card-tab-${theme}`)(page); await box(page).evaluate(el => el.scrollIntoView({ block: "center" })); });
    await shoot(`other-plugin-card-phone-${theme}`, PHONE, theme, async page => { await homeRow(page); await settle(`other-plugin-card-phone-${theme}`)(page); await box(page).evaluate(el => el.scrollIntoView({ block: "center" })); });
  }
}
