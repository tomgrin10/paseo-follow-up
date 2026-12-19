// The pinned Paseo CLI and agent CLIs, from scripts/agent-pins.json: the one source CI's workflows and
// ~/paseo-harness/tools/harness-slot (through install-agent-clis.mjs) install from (invariant agent-pins-one-source).
//   node scripts/pins.mjs --npm [package...]   prints `name@version` specs for npm install --global (all by default)
//   node scripts/pins.mjs --newest-paseo       prints `newestPaseo`, the Paseo harness-slot runs for HARNESS_PASEO=newest
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const PACKAGES = { paseo: "@getpaseo/cli", claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };
const EXACT = /^\d+\.\d+\.\d+$/;

/** The pins file, every package an exact version. */
export function readPins(file = new URL("./agent-pins.json", import.meta.url)) {
  const pins = JSON.parse(readFileSync(file, "utf8"));
  for (const name of Object.values(PACKAGES)) if (!EXACT.test(pins[name] ?? "")) throw new Error(`agent-pins.json: no exact ${name} version`);
  if (!EXACT.test(pins.newestPaseo ?? "")) throw new Error("agent-pins.json: no exact newestPaseo version");
  return pins;
}

const parts = v => v.split(".").map(Number);
export const compare = (a, b) => { const [x, y] = [parts(a), parts(b)]; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };
/** The row of a `from`-sorted table that covers `version`, or null. */
const covering = (rows, version) => rows.filter(r => compare(version, r.from) >= 0).sort((a, b) => compare(b.from, a.from))[0] ?? null;

/**
 * Whether the pinned claude CLI asks for an MCP protocol the pinned Paseo serves: null when they match, else why not.
 * The table in agent-pins.json records each side's protocol by version (2026-11-27: claude 2.1.300 asked Paseo 0.15.4
 * for 2026-07-28 and got no tools); check-agent-tools proves it on the real CLIs.
 */
export function mcpMismatch(pins) {
  const paseo = covering(pins.mcp?.paseo ?? [], pins[PACKAGES.paseo]);
  const claude = covering(pins.mcp?.[PACKAGES.claude] ?? [], pins[PACKAGES.claude]);
  if (!paseo || !claude) return `no MCP protocol recorded for ${!paseo ? `Paseo ${pins[PACKAGES.paseo]}` : `claude ${pins[PACKAGES.claude]}`} in agent-pins.json's mcp table`;
  // Protocol versions are dates: a server answers any it supports up to its newest, and refuses a newer one.
  return claude.asks <= paseo.through ? null : `claude ${pins[PACKAGES.claude]} asks for MCP ${claude.asks}, Paseo ${pins[PACKAGES.paseo]} supports through ${paseo.through}`;
}

/** What differs between the pins and the CLIs on PATH (`run(command, args)` resolves to its stdout), as lines. */
export async function installedDrift(pins, run) {
  const drift = [];
  for (const [command, name] of Object.entries(PACKAGES)) {
    const found = await run(command, ["--version"]).then(out => out.match(/\d+\.\d+\.\d+/)?.[0] ?? "unknown", () => "missing");
    if (found !== pins[name]) drift.push(`${command} on PATH is ${found}, the pin is ${name}@${pins[name]}`);
  }
  return drift;
}

export const npmSpecs = (pins, names = Object.values(PACKAGES)) => names.map(name => {
  if (!(name in pins)) throw new Error(`agent-pins.json pins no ${name}`);
  return `${name}@${pins[name]}`;
});

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] !== "--npm" && args[0] !== "--newest-paseo") { console.error("Usage: node scripts/pins.mjs --npm [package...] | --newest-paseo"); process.exit(2); }
  const pins = readPins();
  if (args[0] === "--newest-paseo") { console.log(pins.newestPaseo); process.exit(0); }
  const why = mcpMismatch(pins);
  if (why) { console.error(`agent-pins.json: ${why}`); process.exit(1); }
  console.log(npmSpecs(pins, args.length > 1 ? args.slice(1) : undefined).join(" "));
}
