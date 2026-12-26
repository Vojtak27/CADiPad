// Písma uživatele: jen v databázi tohohle prohlížeče, nikam se neposílají.
const open = () => new Promise((ok, no) => { const r = indexedDB.open('cadipad', 1); r.onupgradeneeded = () => r.result.createObjectStore('fonts', { keyPath: 'name' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async (mode, act) => { const db = await open(); try { return await new Promise((ok, no) => { const t = db.transaction('fonts', mode), r = act(t.objectStore('fonts')); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); } finally { db.close(); } };
export const fontStore = {
  all: () => run('readonly', s => s.getAll()),
  async add(fonts) { await navigator.storage?.persist?.(); await run('readwrite', s => { for (const f of fonts) s.put(f); }); },
  remove: name => run('readwrite', s => { s.delete(name); }),
};
