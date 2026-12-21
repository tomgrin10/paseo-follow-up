// Diagnostic only (diag/idle-drops, not for merge): preloaded into plugin processes by scale-check when
// SCALE_IDLE_TRACE names a directory. Logs every V8 GC (PerformanceObserver 'gc' entries) and process.memoryUsage()
// every 500 ms to <dir>/<pid>.jsonl, so an idle-window RSS drop can be matched to its source: a V8 collection
// (heapTotal falls with it) or native memory returned (RSS falls, heapTotal doesn't).
const dir = process.env.SCALE_IDLE_TRACE;
if (dir && process.argv.some(a => /plugin-process/.test(a))) {
  const { appendFileSync, mkdirSync } = require("node:fs");
  const { PerformanceObserver, performance } = require("node:perf_hooks");
  try { mkdirSync(dir, { recursive: true }); } catch {}
  const file = `${dir}/${process.pid}.jsonl`;
  const put = o => { try { appendFileSync(file, JSON.stringify(o) + "\n"); } catch {} };
  const mb = n => Math.round(n / 1048576 * 10) / 10;
  new PerformanceObserver(list => {
    for (const e of list.getEntries()) put({ t: "gc", at: Math.round(performance.timeOrigin + e.startTime), ms: Math.round(e.duration * 10) / 10, kind: e.detail?.kind ?? e.kind, flags: e.detail?.flags ?? e.flags });
  }).observe({ entryTypes: ["gc"] });
  setInterval(() => { const m = process.memoryUsage(); put({ t: "mem", at: Date.now(), rss: mb(m.rss), heapTotal: mb(m.heapTotal), heapUsed: mb(m.heapUsed), external: mb(m.external), ab: mb(m.arrayBuffers) }); }, 500).unref();
}
