// Vše jen v databázi tohohle zařízení: písma, tiskové styly, naposledy otevřené výkresy, poznámky.
const STORES = { fonts: 'name', recent: 'name', notes: 'key' };
const open = () => new Promise((ok, no) => { const r = indexedDB.open('cadipad', 2); r.onupgradeneeded = () => { for (const [n, keyPath] of Object.entries(STORES)) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath }); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('Zavři ostatní okna s CADiPadem.')); });
const run = async (store, mode, act) => { const db = await open(); try { return await new Promise((ok, no) => { const t = db.transaction(store, mode), r = act(t.objectStore(store)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); } };
export const fontStore = {
  all: () => run('fonts', 'readonly', s => s.getAll()),
  async add(fonts) { await navigator.storage?.persist?.(); await run('fonts', 'readwrite', s => { for (const f of fonts) s.put(f); }); },
  remove: name => run('fonts', 'readwrite', s => { s.delete(name); }),
};
const KEEP = 6, LIMIT = 60e6;
export const recentStore = {
  all: async () => (await run('recent', 'readonly', s => s.getAll())).sort((a, b) => b.at - a.at),
  async add(name, data) {
    if (data.byteLength > LIMIT) return;
    await run('recent', 'readwrite', s => { s.put({ name, data, at: Date.now() }); });
    for (const r of (await this.all()).slice(KEEP)) await this.remove(r.name);
  },
  remove: name => run('recent', 'readwrite', s => { s.delete(name); }),
};
export const noteStore = {
  get: async key => (await run('notes', 'readonly', s => s.get(key)))?.items ?? [],
  put: (key, items) => run('notes', 'readwrite', s => { items.length ? s.put({ key, items }) : s.delete(key); }),
};
