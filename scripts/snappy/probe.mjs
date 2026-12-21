// Audit-only helper (not a scene): times user actions. Node clock for everything.
// probe(page) installs: an input listener (pointerdown/keydown, capture), a MutationObserver that reports when the
// page's visible signature changes (innerText + aria states + dialog count), and WS frame logging for plugin RPCs.

const SIG = () => {
  const aria = [...document.querySelectorAll("[aria-checked],[aria-expanded],[aria-selected],[aria-pressed],[aria-busy],[aria-disabled]")]
    .filter(e => e.checkVisibility?.() ?? true)
    .map(e => `${e.getAttribute("aria-checked")}${e.getAttribute("aria-expanded")}${e.getAttribute("aria-selected")}${e.getAttribute("aria-pressed")}${e.getAttribute("aria-busy")}${e.getAttribute("aria-disabled")}`).join("");
  if (!document.body) return "";
  return `${document.body.innerText}\u0001${aria}\u0001${document.querySelectorAll('[role="dialog"],[role="menu"],[role="listbox"]').length}`;
};

export async function probe(page) {
  const events = [];
  const rpcs = new Map();
  const t = () => performance.timeOrigin + performance.now();
  await page.exposeBinding("__snap", (_src, kind, detail) => { events.push({ at: t(), kind, detail }); });
  page.on("websocket", socket => {
    socket.on("framesent", f => {
      const text = typeof f.payload === "string" ? f.payload : f.payload.toString("utf8");
      if (!text.includes("plugin.rpc.invoke") && !text.includes("_request")) return;
      const name = text.match(/"(?:method|rpc|name)"\s*:\s*"([a-z][\w.-]+\.[\w.-]+)"/)?.[1] ?? text.match(/"type"\s*:\s*"([a-z_]+_request)"/)?.[1] ?? "?";
      const id = text.match(/"requestId"\s*:\s*"([^"]+)"/)?.[1] ?? text.match(/"id"\s*:\s*"([^"]+)"/)?.[1];
      rpcs.set(id ?? `${name}-${rpcs.size}`, { name, sent: t(), got: null });
    });
    socket.on("framereceived", f => {
      const text = typeof f.payload === "string" ? f.payload : f.payload.toString("utf8");
      const id = text.match(/"requestId"\s*:\s*"([^"]+)"/)?.[1];
      if (id && rpcs.has(id) && rpcs.get(id).got === null) rpcs.get(id).got = t();
    });
  });
  const installer = function installer(sigSrc) {
    if (window.__snapOn) return;
    if (!document.body) { addEventListener("DOMContentLoaded", () => installer(sigSrc), { once: true }); return; }
    window.__snapOn = true;
    const sig = new Function(`return (${sigSrc})()`);
    let last = sig(); let queued = false;
    const check = () => { queued = false; const s = sig(); if (s !== last) { const a = last.split("\u0001")[0], b = s.split("\u0001")[0]; let i = 0; while (i < a.length && a[i] === b[i]) i++; last = s; window.__snap("change", b.slice(Math.max(0, i - 20), i + 60).replace(/\s+/g, " ")); } };
    new MutationObserver(() => { if (!queued) { queued = true; queueMicrotask(check); } }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-checked", "aria-expanded", "aria-selected", "aria-pressed", "aria-busy", "aria-disabled", "role", "hidden", "style"] });
    for (const ev of ["pointerdown", "keydown"]) addEventListener(ev, e => window.__snap("input", `${ev}:${e.key ?? ""}`), { capture: true });
  };
  const src = `(${installer})(${JSON.stringify(SIG.toString())})`;
  await page.addInitScript(src);
  await page.evaluate(src).catch(() => {});
  /**
   * Runs `act` (which must perform one user input), then waits until `done(page)` resolves (the final state) or `cap` ms,
   * then 1.5 s of quiet. Returns { first, done, settled, rpcs } in ms from the input.
   */
  return async function measure(label, act, { done = null, cap = 15000 } = {}) {
    await page.evaluate(src).catch(() => {});
    events.length = 0; rpcs.clear();
    const start = t();
    const extra = await act();
    if (typeof extra === "string") label = `${label} [${extra}]`;
    const actEnd = t();
    let doneAt = null;
    if (done) { try { await done(page, cap); doneAt = t(); } catch { doneAt = null; } }
    // Quiet: no signature change for 1.5 s (or cap).
    for (let quiet = 0, n = 0; quiet < 1500 && n < 60; n++) { const before = events.length; await page.waitForTimeout(250); quiet = events.length === before ? quiet + 250 : 0; }
    // The last input the act made (a menu opened, then its item pressed): time from the press that did the thing.
    const input = events.filter(e => e.kind === "input" && e.at >= start - 5 && e.at <= actEnd).at(-1)?.at ?? start;
    const changes = events.filter(e => e.kind === "change" && e.at >= input);
    const ms = v => v === null || v === undefined ? null : Math.round(v - input);
    const list = [...rpcs.values()].filter(r => r.sent >= input - 5).map(r => ({ name: r.name, sentAt: ms(r.sent), rtt: r.got ? Math.round(r.got - r.sent) : null }));
    const res = { label, first: ms(changes[0]?.at), firstText: changes[0]?.detail ?? null, done: ms(doneAt), settled: ms(changes.at(-1)?.at), changes: changes.length, rpcs: list };
    console.log(`[snappy] ${JSON.stringify(res)}`);
    return res;
  };
}
