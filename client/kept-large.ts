/**
 * a-big-list-is-kept-too: where a last-known record too long for localStorage lives on web and desktop, IndexedDB. The
 * record is the same text under the same key (client/last-known.ts), and localStorage holds only a marker that says one
 * is here, so a client without one never waits. Any failure (no IndexedDB, private mode, a full disk) keeps nothing.
 */
/** The few IndexedDB calls used here: the client is typed for React Native, without the browser's own types. */
type Ask<T> = { result: T; onsuccess: (() => void) | null; onerror: (() => void) | null };
type Table = { get(key: string): Ask<unknown>; put(value: string, key: string): Ask<unknown>; delete(key: string): Ask<unknown>; getAllKeys(): Ask<unknown[]> };
type Transaction = { objectStore(name: string): Table; oncomplete: (() => void) | null; onabort: (() => void) | null; onerror: (() => void) | null };
type Database = { transaction(name: string, mode: "readonly" | "readwrite"): Transaction; createObjectStore(name: string): unknown; close(): void; onversionchange: (() => void) | null; onclose: (() => void) | null };
type Factory = { open(name: string, version: number): Ask<Database> & { onupgradeneeded: (() => void) | null; onblocked: (() => void) | null } };
const web = globalThis as { indexedDB?: Factory; localStorage?: unknown };

const DB = "follow-up-last-known", TABLE = "records";
let opened: Promise<Database | null> | null = null;
let live: Database | null = null;

export const largeStorage = (): boolean => { try { return !!web.indexedDB && !!web.localStorage; } catch { return false; } };

function open(): Promise<Database | null> {
  return opened ??= new Promise(done => {
    const failed = () => { opened = null; done(null); };
    try {
      const ask = web.indexedDB!.open(DB, 1);
      ask.onupgradeneeded = () => { ask.result.createObjectStore(TABLE); };
      ask.onerror = failed; ask.onblocked = failed;
      ask.onsuccess = () => {
        live = ask.result;
        const gone = () => { live = null; opened = null; };
        live.onversionchange = () => { live?.close(); gone(); }; live.onclose = gone;
        done(live);
      };
    } catch { failed(); }
  });
}

/** One transaction; resolves to its request's result, or undefined when anything failed. */
async function run<T>(mode: "readonly" | "readwrite", work: (table: Table) => Ask<T>): Promise<{ ok: boolean; value?: T }> {
  // An open database is used at once, not a microtask later: a page being hidden may run nothing more.
  const db = live ?? await open(); if (!db) return { ok: false };
  return new Promise(done => {
    try {
      const t = db.transaction(TABLE, mode); const ask = work(t.objectStore(TABLE));
      t.oncomplete = () => done({ ok: true, value: ask.result }); t.onabort = t.onerror = () => done({ ok: false });
    } catch { done({ ok: false }); }
  });
}

export const readLarge = async (key: string): Promise<string | null> => { const r = await run("readonly", t => t.get(key)); return typeof r.value === "string" ? r.value : null; };
export const writeLarge = async (key: string, text: string): Promise<boolean> => (await run("readwrite", t => t.put(text, key))).ok;

const TURN_MS = 25;
/** The most the wait takes by the clock: a hidden tab stretches every short timer to a second or more. */
export const FREE_WAIT_MAX_MS = 5_000;
/**
 * Calls `done` once the page has been free for `ms`, counted in short turns: one timer over the whole wait is due the
 * moment a freeze ends, before IndexedDB's answer gets its turn. `FREE_WAIT_MAX_MS` ends it anyway. Returns the cancel.
 */
export function freeWait(ms: number, done: () => void): () => void {
  let left = Math.ceil(ms / TURN_MS); const end = Date.now() + FREE_WAIT_MAX_MS; let timer: ReturnType<typeof setTimeout>;
  const turn = () => { if (left-- > 0 && Date.now() < end) timer = setTimeout(turn, TURN_MS); else done(); };
  turn();
  return () => clearTimeout(timer);
}

/** Deletes every record `wanted` no longer names. */
export async function pruneLarge(wanted: (key: string) => boolean): Promise<void> {
  const keys = (await run("readonly", t => t.getAllKeys())).value ?? [];
  for (const k of keys.map(String)) if (!wanted(k)) await run("readwrite", t => t.delete(k));
}
