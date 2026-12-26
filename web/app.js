import { View } from './view.js';
import { fontStore } from './store.js';
import { groupsFor, matches } from './filters.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const num = (v, d = 2) => Number(v).toLocaleString('cs-CZ', { minimumFractionDigits: d, maximumFractionDigits: d });
const KINDS = { Line: 'Úsečka', LwPolyline: 'Křivka', Polyline2D: 'Křivka 2D', Polyline3D: 'Křivka 3D', Polyline: 'Křivka', Arc: 'Oblouk', Circle: 'Kružnice', Ellipse: 'Elipsa', Spline: 'Spline', Text: 'Text', MText: 'Odstavcový text', Insert: 'Blok', Hatch: 'Šrafa', Dimension: 'Kóta', Solid3D: '3D těleso', Body: 'Těleso', Surface: 'Plocha', Region: 'Oblast', Mesh: 'Síť', PolyfaceMesh: 'Síť', Face3D: '3D plocha', Solid: 'Výplň', Point: 'Bod', MultiLeader: 'Odkaz', Leader: 'Odkaz', Viewport: 'Výřez', RasterImage: 'Rastr', Wipeout: 'Maska', Table: 'Tabulka' };

const state = { summary: null, info: null, name: '', vis: new Map(), state: null, kinds: new Set(), dim: false, query: '', selected: -1, marking: false, fonts: [], xrefs: [], three: false };
let view, worker, calls = new Map(), counter = 0, serial = 0;

function startWorker() {
  worker?.terminate(); for (const c of calls.values()) c.reject(new Error('Výpočet se přerušil.')); calls = new Map();
  worker = new Worker('worker.js', { type: 'module' });
  worker.onmessage = ({ data }) => {
    const c = calls.get(data.n); calls.delete(data.n); if (!c) return;
    if (data.error) { const e = new Error(data.error); e.fatal = data.fatal; c.reject(e); } else c.resolve(data.result);
  };
  worker.onerror = e => { for (const c of calls.values()) c.reject(new Error(e.message || 'Jádro aplikace se nenačetlo.')); calls.clear(); };
}
const ask = (type, payload = {}, transfer = []) => new Promise((resolve, reject) => { const n = ++counter; calls.set(n, { resolve, reject }); worker.postMessage({ n, type, ...payload }, transfer); });
const sendFonts = () => ask('fonts', { fonts: state.fonts });

function busy(text) { $('busy').hidden = !text; $('busy').textContent = text || ''; }
let hintTimer; function hint(text, ms = 5000) { $('hint').textContent = text; $('hint').hidden = false; clearTimeout(hintTimer); hintTimer = setTimeout(() => $('hint').hidden = true, ms); }
async function guard(work) {
  try { await work(); } catch (e) {
    console.error(e); busy('');
    if (e.fatal) { startWorker(); await sendFonts(); hint('Výkres se nepodařilo zpracovat. Nejspíš je na paměť zařízení moc velký nebo obsahuje něco, co aplikace nezná.', 12000); }
    else hint('Nepovedlo se: ' + e.message, 12000);
  }
}

async function openDrawing(file) {
  const run = ++serial; $('empty').hidden = true; busy('Čtu ' + file.name + '…');
  const data = await file.arrayBuffer(); const summary = await ask('open', { data }, [data]); if (run !== serial) return;
  Object.assign(state, { summary, name: file.name, selected: -1, marking: false, state: null, kinds: new Set(), query: '', xrefs: [], vis: new Map(summary.layers.map(l => [l.name, l.on])) });
  $('title').textContent = file.name;
  const s = $('layout'); s.replaceChildren(new Option('Model', ''), ...summary.layouts.map(n => new Option(n, n))); s.hidden = !summary.layouts.length;
  await compileLayout(); showTab('layers');
  const c = state.info.core; if (Math.max(c[0][1] - c[0][0], c[1][1] - c[1][0]) > 5000) hint('Výkres je rozložený na velké ploše. Klepni na název hladiny a přiblížím ji.', 9000);
}
async function compileLayout(keep) {
  const run = serial; busy('Připravuji geometrii…');
  const old = keep && view.info ? { t: view.target.map((v, i) => v + view.info.origin[i]), z: view.zoom } : null;
  const result = await ask('compile', { layout: $('layout').value }); if (run !== serial) return;
  state.info = result.info; state.selected = -1; state.item = null; view.load(result);
  if (old) { view.target = old.t.map((v, i) => v - result.info.origin[i]); view.zoom = old.z; }
  for (const n of result.info.layers) if (!state.vis.has(n)) state.vis.set(n, true);
  busy(''); applyMarks(); applyLayers(); renderAll();
  if (result.info.truncated) hint('Výkres je příliš velký, zobrazuje se jen jeho část.', 12000);
}

// ---- hladiny
const filtering = () => state.state || state.kinds.size;
const shown = n => state.vis.get(n) && matches(n, state.state, state.kinds);
function applyLayers() {
  if (!state.info) return;
  view.setLayers(state.info.layers.map(n => !state.vis.get(n) ? 0 : matches(n, state.state, state.kinds) ? 2 : state.dim ? 1 : 0));
}
function allLayers() {
  const table = new Map(state.summary.layers.map(l => [l.name, l]));
  for (const n of state.info?.layers ?? []) if (!table.has(n)) table.set(n, { name: n, color: '#ffffff', count: 0, length: 0, measured: 0, bim: 0 });
  return [...table.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs', { numeric: true }));
}
const unit = () => state.summary?.units === 6 ? ' m' : '';
function renderLayers() {
  const box = $('tab-layers'); if (!state.summary) { box.replaceChildren(el('p', { className: 'soft', textContent: 'Nejdřív otevři výkres.' })); return; }
  const layers = allLayers(), used = new Set(state.info?.layers ?? []), names = layers.map(l => l.name), groups = groupsFor(names);
  const chip = (g, on, act) => { const b = el('button', { textContent: g.label }); b.setAttribute('aria-pressed', on); b.onclick = () => { act(); applyLayers(); renderLayers(); }; return b; };
  const kids = [];
  if (groups.state.length) kids.push(el('div', { className: 'chips' }, ...groups.state.map(g => chip(g, state.state === g.id, () => state.state = state.state === g.id ? null : g.id))));
  if (groups.kinds.length) kids.push(el('div', { className: 'chips' }, ...groups.kinds.map(g => chip(g, state.kinds.has(g.id), () => state.kinds.has(g.id) ? state.kinds.delete(g.id) : state.kinds.add(g.id)))));
  if (groups.state.length || groups.kinds.length) {
    const c = el('input', { type: 'checkbox', checked: state.dim }); c.onchange = () => { state.dim = c.checked; applyLayers(); };
    kids.push(el('label', { className: 'check' }, c, 'Ostatní jen ztlumit'));
  }
  const search = el('input', { type: 'search', placeholder: 'Hledat hladinu', value: state.query }); search.setAttribute('aria-label', 'Hledat hladinu');
  const list = el('div'), total = el('div', { className: 'total' });
  const visible = () => layers.filter(l => (used.has(l.name) || l.count) && l.name.toLocaleLowerCase('cs').includes(state.query.toLocaleLowerCase('cs')));
  const fill = () => {
    list.replaceChildren(...visible().map(l => {
      const on = shown(l.name), row = el('div', { className: 'layer' + (on ? '' : ' off') });
      const sw = el('span', { className: 'swatch' }); sw.style.background = l.color;
      const eye = el('button', { className: 'eye' }, sw); eye.setAttribute('aria-label', (state.vis.get(l.name) ? 'Skrýt ' : 'Zobrazit ') + l.name);
      eye.onclick = () => { state.vis.set(l.name, !state.vis.get(l.name)); applyLayers(); fill(); };
      const facts = [l.count ? l.count + ' ks' : 'jen v blocích nebo xrefu', l.measured ? num(l.length) + unit() : null, l.bim ? l.bim + '× BIM' : null].filter(Boolean).join(', ');
      const name = el('button', { className: 'name' }, l.name, el('small', { textContent: facts }));
      name.onclick = () => { const i = state.info.layers.indexOf(l.name), b = i < 0 ? null : view.bounds((_, layer) => layer === i); if (b) view.fit(b); else hint('V téhle hladině není nic vidět.'); };
      row.append(eye, name); return row;
    }));
    const on = layers.filter(l => shown(l.name)), sum = on.reduce((s, l) => s + l.length, 0), n = on.reduce((s, l) => s + l.measured, 0);
    total.replaceChildren(el('strong', { textContent: 'Délka ve viditelných hladinách: ' + num(sum) + unit() }), el('div', { className: 'soft', textContent: n + ' prvků s délkou, jen model bez obsahu bloků. U 3D těles se bere Délka z BIM.' }));
  };
  search.oninput = () => { state.query = search.value; fill(); };
  const all = v => () => { for (const l of visible()) state.vis.set(l.name, v); applyLayers(); fill(); };
  kids.push(search, el('div', { className: 'row' }, el('button', { textContent: 'Zapnout vše', onclick: all(true) }), el('button', { textContent: 'Vypnout vše', onclick: all(false) })),
    el('p', { className: 'soft', textContent: 'Barevný čtverec hladinu zapne nebo vypne, klepnutí na název ji přiblíží.' }), list, total);
  box.replaceChildren(...kids); fill();
}

// ---- prvek
const rows = list => el('table', {}, el('tbody', {}, ...list.map(([k, v]) => el('tr', {}, el('td', { textContent: k }), el('td', { textContent: text(v) })))));
const text = v => v == null || v === '' ? '–' : Array.isArray(v) ? v.map(text).join('; ') : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : num(v, 3)) : String(v);
const TECHNICAL = new Set(['GeomHash', 'PathString', 'Profile', 'ProfileGuid', 'XAxis', 'YAxis', 'StartPoint', 'EndPoint', 'InstancePropertySets', 'IfcType']);
function renderItem() {
  const box = $('tab-item'), i = state.item, kids = [];
  if (i) {
    kids.push(el('h2', { textContent: KINDS[i.kind] || i.kind }));
    kids.push(el('div', { className: 'row' },
      el('button', { textContent: 'Přiblížit', onclick: () => { const b = view.bounds(id => id === state.selected); if (b) view.fit(b); } }),
      el('button', { textContent: 'Jen tahle hladina', onclick: () => { for (const n of state.vis.keys()) state.vis.set(n, n === i.layer); state.state = null; state.kinds.clear(); applyLayers(); renderLayers(); } })));
    kids.push(rows([['Hladina', i.layer], ['Barva', i.color ?? 'dle hladiny' + (i.layerColor ? ' ' + i.layerColor : '')],
      ['Typ čáry', /^bylayer$/i.test(i.linetype ?? '') ? 'dle hladiny' + (i.layerLinetype ? ' (' + i.layerLinetype + ')' : '') : i.linetype],
      ['Tloušťka čáry', i.lineweight == null ? 'dle hladiny' : num(i.lineweight) + ' mm'], ['Handle', i.handle], ...(i.geometry ?? [])]));
    if (i.attributes?.length) kids.push(el('h2', { textContent: 'Atributy bloku' }), rows(i.attributes));
    if (i.bim) {
      if (!i.bim.complete) kids.push(el('p', { className: 'warn', textContent: 'Vlastnosti se nepodařilo přečíst celé. Níže jsou jen nalezené texty.' }));
      const sets = new Map(), tech = [];
      for (const [k, v] of i.bim.props) {
        const name = k.replace(/~User$/, ''); if (TECHNICAL.has(k)) { tech.push([name, v]); continue; }
        const m = name.match(/^(CCI|DS|\p{L}{1,4}_\p{L})_(.+)$/u), set = m ? m[1] : 'Základní';
        if (!sets.has(set)) sets.set(set, []); sets.get(set).push([m && set !== 'CCI' ? m[2] : name, v]);
      }
      for (const [set, list] of sets) kids.push(el('h2', { textContent: 'BIM: ' + set }), rows(list));
      if (tech.length) kids.push(el('details', {}, el('summary', { textContent: 'Technické údaje BricsCADu' }), rows(tech)));
    } else if (i.body) kids.push(el('p', { className: 'warn', textContent: 'Tohle těleso nemá žádné BIM vlastnosti.' }));
    const x = Object.entries(i.xdata ?? {}); if (x.length) kids.push(el('h2', { textContent: 'Rozšířená data' }), rows(x));
  } else kids.push(el('p', { className: 'soft', textContent: state.summary ? 'Klepni ve výkresu na čáru, blok nebo těleso.' : 'Nejdřív otevři výkres.' }));
  if (state.summary?.solids) {
    const missing = state.info?.withoutBim ?? [];
    kids.push(el('h2', { textContent: 'Kontrola BIM' }), el('p', { textContent: `Těles v modelu: ${state.summary.solids}, s vlastnostmi: ${state.summary.bim}.` }));
    if (missing.length) { const b = el('button', { textContent: 'Zvýraznit tělesa bez vlastností (' + missing.length + ')' }); b.setAttribute('aria-pressed', state.marking); b.onclick = () => { state.marking = !state.marking; applyMarks(); renderItem(); }; kids.push(b); }
  }
  box.replaceChildren(...kids);
}
function applyMarks() { if (state.info) view.setMarks(16384, state.marking ? state.info.withoutBim : [], state.selected); }
async function select(x, y) {
  if (!state.info) return; const id = view.pick(x, y); state.selected = id; applyMarks();
  const item = id < 0 ? null : await ask('info', { id }); if (state.selected !== id) return;
  state.item = item; renderItem(); if (item) showTab('item');
}

// ---- soubor a písma
function renderFile() {
  const box = $('tab-file'), i = state.info, kids = [];
  kids.push(el('h2', { textContent: 'Moje písma' }), el('p', { className: 'soft', textContent: 'Písma SHX a TTF se uloží jen do tohohle zařízení. Potřebují je hlavně typy čar se značkami.' }));
  kids.push(...state.fonts.map(f => el('div', { className: 'font' }, f.name, el('button', { textContent: 'Odebrat', onclick: () => guard(async () => { await fontStore.remove(f.name); await reloadFonts(); }) }))));
  kids.push(el('div', { className: 'row' }, el('button', { textContent: 'Přidat písma', onclick: () => $('pick-fonts').click() })));
  if (i) {
    if (i.missingFonts.length) kids.push(el('h2', { textContent: 'Ve výkresu chybí písma' }), el('ul', {}, ...i.missingFonts.map(f => el('li', { textContent: f }))), el('p', { className: 'soft', textContent: 'Texty jsou zatím náhradním písmem. Značky v typech čar se bez svého SHX nekreslí.' }));
    const xr = Object.entries(i.skipped).filter(([k]) => /xref/i.test(k)), other = Object.entries(i.skipped).filter(([k]) => !/xref/i.test(k));
    kids.push(el('h2', { textContent: 'Připojené výkresy (xref)' }));
    if (state.xrefs.length) kids.push(el('ul', {}, ...state.xrefs.map(n => el('li', { textContent: n }))));
    kids.push(el('p', { className: 'soft', textContent: xr.length ? 'Některé připojené výkresy chybí. Vyber je tady.' : 'Tenhle výkres žádný chybějící xref nehlásí.' }));
    if (xr.length) kids.push(el('div', { className: 'row' }, el('button', { textContent: 'Přidat xrefy', onclick: () => $('pick-xref').click() })));
    if (i.simplifiedLinetypes) kids.push(el('p', { className: 'warn', textContent: 'Výkres je velký, čáry jsou proto kreslené plně bez typů čar.' }));
    if (i.pictures || i.fallbacks.length || other.length) kids.push(el('h2', { textContent: 'Co se nezobrazuje přesně' }), el('ul', {}, i.pictures ? el('li', { textContent: 'Rastrové obrázky: ' + i.pictures }) : null, ...i.fallbacks.map(k => el('li', { textContent: k + ': zjednodušeně' })), ...other.slice(0, 30).map(([k, n]) => el('li', { textContent: k + ' (' + n + '×)' }))));
  }
  kids.push(el('h2', { textContent: 'O aplikaci' }), el('p', { className: 'soft', textContent: 'Verze __VERSION__. Aplikace výkresy jen čte, nic v nich nemění. DWG čte knihovna acadrust (licence MPL 2.0), náhradní písmo je Liberation (OFL).' }));
  box.replaceChildren(...kids);
}
async function reloadFonts() { state.fonts = await fontStore.all(); await sendFonts(); if (state.summary) await compileLayout(true); else renderFile(); }

function showTab(n) { for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab === n); for (const t of ['layers', 'item', 'file']) $('tab-' + t).hidden = t !== n; }
function renderAll() { renderLayers(); renderItem(); renderFile(); }

// ---- dotyk
function gestures(c) {
  const p = new Map(); let moved = 0, start = 0, multi = false;
  const pos = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const pair = () => { const [a, b] = [...p.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); p.set(e.pointerId, pos(e)); if (p.size === 1) { moved = 0; start = performance.now(); multi = false; } else multi = true; });
  c.addEventListener('pointermove', e => {
    if (!p.has(e.pointerId)) return; const old = p.get(e.pointerId), now = pos(e), dx = now[0] - old[0], dy = now[1] - old[1];
    if (p.size === 1) {
      moved += Math.hypot(dx, dy); p.set(e.pointerId, now); if (moved < 8 || multi && moved < 14) return;
      const pan = !state.three || e.shiftKey || e.buttons & 6; pan ? view.pan(dx, dy) : view.orbit(dx, dy);
    } else if (p.size === 2) { const a = pair(); p.set(e.pointerId, now); const b = pair(); view.pan(b.x - a.x, b.y - a.y); if (a.d > 10 && b.d > 10) view.zoomAt(b.x, b.y, b.d / a.d); }
    else p.set(e.pointerId, now);
  });
  const end = e => { if (!p.delete(e.pointerId)) return; if (e.type === 'pointerup' && !multi && moved < 8 && performance.now() - start < 600) guard(() => select(...pos(e))); if (p.size) moved = 0; };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  c.addEventListener('wheel', e => { e.preventDefault(); view.zoomAt(...pos(e), Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015))); }, { passive: false });
  c.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('gesturestart', e => e.preventDefault());
}
const picked = (id, act) => $(id).addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) guard(() => act(f)); });
const loaded = files => Promise.all(files.map(async f => ({ name: f.name, data: await f.arrayBuffer() })));

function main() {
  try { view = new View($('view')); } catch (e) { $('empty').querySelector('p').textContent = e.message; return; }
  window.cadipad = { view, state };
  view.onlost = () => { hint('Zařízení uvolnilo grafickou paměť. Otevři výkres znovu.', 20000); };
  startWorker(); gestures($('view'));
  $('open').onclick = $('open2').onclick = () => $('pick-drawing').click();
  picked('pick-drawing', f => openDrawing(f[0]));
  picked('pick-fonts', async f => {
    const good = f.filter(x => /\.(shx|shp|ttf|otf)$/i.test(x.name)); if (good.length < f.length) hint('Beru jen soubory SHX, SHP, TTF a OTF.');
    if (!good.length) return; await fontStore.add(await loaded(good)); await reloadFonts();
  });
  picked('pick-xref', async f => { const files = await loaded(f); await ask('xref', { files }); state.xrefs = [...new Set([...state.xrefs, ...f.map(x => x.name)])]; await compileLayout(true); });
  $('layout').onchange = () => guard(() => { setThree(false); return compileLayout(); });
  $('fit').onclick = () => view.fit();
  const setThree = on => { state.three = on; view.set3d(on); $('v2d').setAttribute('aria-pressed', !on); $('v3d').setAttribute('aria-pressed', on); if (on) hint('Jedním prstem otáčíš, dvěma posouváš a přibližuješ.'); };
  $('v2d').onclick = () => setThree(false); $('v3d').onclick = () => state.three || setThree(true);
  $('bg').onclick = () => { view.light = !view.light; $('bg').textContent = view.light ? 'Tmavé pozadí' : 'Světlé pozadí'; view.redraw(); };
  $('toggle').onclick = () => { const p = $('panel'); p.hidden = !p.hidden; $('toggle').setAttribute('aria-pressed', !p.hidden); };
  for (const b of document.querySelectorAll('nav button')) b.onclick = () => showTab(b.dataset.tab);
  const stage = $('stage'); stage.addEventListener('dragover', e => e.preventDefault()); stage.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) guard(() => openDrawing(f)); });
  renderAll(); guard(reloadFonts);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(console.warn);
}
main();
