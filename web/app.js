import { View, MISSING } from './view.js';
import { Overlay } from './overlay.js';
import { INKS, notesToDxf } from './dxf.js';
import { toSJTSK, inSJTSK } from './sjtsk.js';
import { fontStore, recentStore, noteStore } from './store.js';
import { groupsFor, matches } from './filters.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(k => k != null)); return e; };
const num = (v, d = 2) => Number(v).toLocaleString('cs-CZ', { minimumFractionDigits: d, maximumFractionDigits: d });
const KINDS = { Line: 'Úsečka', LwPolyline: 'Křivka', Polyline2D: 'Křivka 2D', Polyline3D: 'Křivka 3D', Polyline: 'Křivka', Arc: 'Oblouk', Circle: 'Kružnice', Ellipse: 'Elipsa', Spline: 'Spline', Text: 'Text', MText: 'Odstavcový text', Insert: 'Blok', Hatch: 'Šrafa', Dimension: 'Kóta', Solid3D: '3D těleso', Body: 'Těleso', Surface: 'Plocha', Region: 'Oblast', Mesh: 'Síť', PolyfaceMesh: 'Síť', Face3D: '3D plocha', Solid: 'Výplň', Point: 'Bod', MultiLeader: 'Odkaz', Leader: 'Odkaz', Viewport: 'Výřez', RasterImage: 'Rastr', Wipeout: 'Maska', Table: 'Tabulka' };

const state = { summary: null, info: null, name: '', vis: new Map(), state: null, kinds: new Set(), dim: false, query: '', selected: -1, marking: false, fonts: [], xrefs: [], three: false, layout: '', plot: 'auto', lts: 1, tool: 'pick', picks: new Set(), editMode: 'pick', undo: false, redo: false, dirty: false, drawLayer: '', noteMode: 'draw', ink: 0, bim: null, theme: '' };
let view, over, worker, calls = new Map(), counter = 0, serial = 0;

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

async function openDrawing(file, kept) {
  if (state.dirty && !confirm('Úpravy ve výkresu ' + state.name + ' nejsou uložené. Opravdu otevřít jiný?')) return;
  const run = ++serial; $('empty').hidden = true; busy('Čtu ' + file.name + '…');
  const data = await file.arrayBuffer(); if (!kept) recentStore.add(file.name, data.slice(0)).catch(console.warn);
  let summary; try { summary = await ask('open', { data }, [data]); } catch (e) { if (!state.summary) $('empty').hidden = false; throw e; } if (run !== serial) return;
  Object.assign(state, { summary, name: file.name, selected: -1, marking: false, state: null, kinds: new Set(), query: '', xrefs: [], picks: new Set(), editMode: 'pick', undo: false, redo: false, dirty: false, drawLayer: '', layout: '', plot: 'auto', lts: 1, theme: '', vis: new Map(summary.layers.map(l => [l.name, l.on])) });
  $('title').textContent = file.name; $('tools').hidden = false; setThree(false, true); setTool('pick'); renderSheets();
  await compileLayout(); showTab('layers');
  const c = state.info.core; if (Math.max(c[0][1] - c[0][0], c[1][1] - c[1][0]) > 5000) hint('Výkres je rozložený na velké ploše. Klepni na název hladiny a přiblížím ji.', 9000);
}
const noteKey = () => state.name + '|' + state.layout;
async function compileLayout(keep) {
  const run = serial; busy(state.layout ? 'Připravuji list…' : 'Připravuji geometrii…');
  const old = keep && view.info ? { t: view.target.map((v, i) => v + view.info.origin[i]), z: view.zoom } : null;
  const result = await ask('compile', { layout: state.layout, plot: state.plot, lts: state.lts }); if (run !== serial) return;
  state.info = result.info; state.selected = -1; state.item = null; state.picks = new Set(); over.points = []; over.spot = null; view.load(result);
  if (old) { view.target = old.t.map((v, i) => v - result.info.origin[i]); view.zoom = old.z; }
  for (const n of result.info.layers) if (!state.vis.has(n)) state.vis.set(n, true);
  state.bim = state.summary.bim ? await ask('bim') : null; over.notes = await noteStore.get(noteKey()).catch(() => []);
  $('dims').hidden = $('bg').hidden = !!state.layout; $('fit').textContent = state.layout ? 'Celý list' : 'Celý výkres';
  busy(''); applyMarks(); applyLayers(); renderAll(); renderBar();
  if (state.layout && result.info.min[0] > result.info.max[0]) hint('Tenhle list je prázdný.');
  if (result.info.truncated) hint('Výkres je příliš velký, zobrazuje se jen jeho část.', 12000);
}
function renderSheets() {
  const names = ['', ...state.summary.layouts]; $('sheets').hidden = names.length < 2;
  $('sheets').replaceChildren(...names.map(n => { const b = el('button', { textContent: n || 'Model' }); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', n === state.layout); b.onclick = () => guard(async () => { if (n === state.layout) return; state.layout = n; setThree(false, true); renderSheets(); await compileLayout(); }); return b; }));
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
    if (i.inViewport?.length) kids.push(el('h2', { textContent: 'Hladina v tomhle výřezu' }), rows(i.inViewport));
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
  box.replaceChildren(...kids);
}
const THEME = [[0, 114, 178], [230, 159, 0], [0, 158, 115], [204, 121, 167], [86, 180, 233], [213, 94, 0], [150, 120, 230], [170, 190, 40], [240, 110, 110], [90, 200, 190]];
const clean = k => k.replace(/~User$/, '');
function themeValues() {
  const groups = new Map(); for (const [id, , , props] of state.bim ?? []) { const v = text(props[state.theme]); if (!groups.has(v)) groups.set(v, []); groups.get(v).push(id); }
  return [...groups].sort((a, b) => b[1].length - a[1].length).map(([value, ids], i) => ({ value, ids, color: THEME[i] ?? [140, 150, 155] }));
}
function applyMarks() {
  if (!state.info) return; const colors = new Map();
  for (const id of state.picks) colors.set(id, [255, 138, 0]);
  if (state.theme) for (const g of themeValues()) for (const id of g.ids) colors.set(id, g.color);
  if (state.marking) for (const id of state.info.withoutBim) colors.set(id, MISSING);
  view.setMarks(state.info.ids, colors, state.selected);
}
function renderBim() {
  const has = !!state.summary?.solids; document.querySelector('[data-tab=bim]').hidden = !has; const box = $('tab-bim'); if (!has) { box.replaceChildren(); return; }
  const missing = state.info?.withoutBim ?? [], kids = [el('h2', { textContent: 'Kontrola' }), el('p', { textContent: `Těles v modelu: ${state.summary.solids}, s vlastnostmi: ${state.summary.bim}.` })];
  if (state.summary.bimIncomplete) kids.push(el('p', { className: 'warn', textContent: `U ${state.summary.bimIncomplete} prvků se vlastnosti nepřečetly celé.` }));
  if (missing.length) { const b = el('button', { textContent: 'Zvýraznit tělesa bez vlastností (' + missing.length + ')' }); b.setAttribute('aria-pressed', state.marking); b.onclick = () => { state.marking = !state.marking; applyMarks(); renderBim(); }; kids.push(b); }
  if (state.bim?.length) {
    const keys = [...new Set(state.bim.flatMap(r => Object.keys(r[3])))].filter(k => !TECHNICAL.has(k)).sort((a, b) => clean(a).localeCompare(clean(b), 'cs'));
    const pick = el('select', {}, new Option('Barvy z výkresu', ''), ...keys.map(k => new Option(clean(k), k, false, k === state.theme))); pick.setAttribute('aria-label', 'Obarvit podle vlastnosti');
    pick.onchange = () => { state.theme = pick.value; applyMarks(); renderBim(); };
    kids.push(el('h2', { textContent: 'Obarvit podle vlastnosti' }), pick);
    if (state.theme) kids.push(...themeValues().map(g => { const i = el('i'); i.style.background = `rgb(${g.color})`; const b = el('button', { className: 'legend' }, i, el('span', { textContent: g.value }), el('span', { textContent: g.ids.length + ' ks' })); b.onclick = () => { const s = new Set(g.ids), r = view.bounds(id => s.has(id)); if (r) view.fit(r); }; return b; }));
    kids.push(el('h2', { textContent: 'Tabulka vlastností' }), el('p', { className: 'soft', textContent: 'Všechny prvky a jejich vlastnosti jako CSV pro Excel.' }), el('button', { textContent: 'Uložit nebo sdílet tabulku', onclick: () => guard(() => {
      const cell = v => { let t = Array.isArray(v) ? v.join(' ') : typeof v === 'number' ? String(v).replace('.', ',') : v ?? ''; t = String(t); if (typeof v === 'string' && /^[+\-=@]/.test(t)) t = `="${t.replace(/"/g, '""')}"`; return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
      const csv = '\ufeff' + [['Hladina', 'Handle', ...keys.map(clean)], ...state.bim.map(([, h, l, p]) => [l, h, ...keys.map(k => p[k])])].map(r => r.map(cell).join(';')).join('\r\n');
      return share(new File([csv], base() + ' vlastnosti.csv', { type: 'text/csv' }));
    }) }));
  }
  box.replaceChildren(...kids);
}
const base = () => state.name.replace(/\.[^.]+$/, '') + (state.layout ? ' ' + state.layout : '');
async function share(file) {
  if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const a = el('a', { href: URL.createObjectURL(file), download: file.name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function select(x, y) {
  if (!state.info) return; const id = view.pick(x, y); state.selected = id; applyMarks();
  const item = id < 0 ? null : await ask('info', { id }); if (state.selected !== id) return;
  if (item && !state.three) { const s = view.snap(x, y, 14), p = s.kind === 'free' ? null : over.real(s.p); if (p && !state.layout) item.geometry = [...(item.geometry ?? []), ['Klepnutý bod X', p[0]], ['Klepnutý bod Y', p[1]], ...(Math.abs(p[2]) > 1e-6 ? [['Klepnutý bod výška', p[2]]] : [])]; }
  if (item && state.layout && state.info.sheet) {
    const w = view.toWorld(x, y), sh = state.info.sheet, at = sh.viewports.map((v, k) => [v, sh.overrides[k]]).filter(([v]) => Math.abs(w[0] - v[0]) <= v[2] / 2 && Math.abs(w[1] - v[1]) <= v[3] / 2).sort((a, b) => a[0][2] * a[0][3] - b[0][2] * b[0][3])[0], o = at?.[1]?.[item.layer];
    if (o) item.inViewport = [o.linetype && ['Typ čáry', o.linetype], o.color && ['Barva', o.color], o.lineweight != null && ['Tloušťka čáry', num(o.lineweight) + ' mm']].filter(Boolean);
  }
  state.item = item; renderItem(); if (item) showTab('item');
}

// ---- soubor a písma
function renderFile() {
  const box = $('tab-file'), i = state.info, kids = [];
  kids.push(el('h2', { textContent: 'Moje písma a tiskové styly' }), el('p', { className: 'soft', textContent: 'Písma SHX, TTF a tiskové styly CTB se uloží jen do tohohle zařízení. Bez SHX se nekreslí značky v typech čar.' }));
  kids.push(...state.fonts.map(f => el('div', { className: 'font' }, f.name, el('button', { textContent: 'Odebrat', onclick: () => guard(async () => { await fontStore.remove(f.name); await reloadFonts(); }) }))));
  kids.push(el('div', { className: 'row' }, el('button', { textContent: 'Přidat soubory', onclick: () => $('pick-fonts').click() })));
  if (i) {
    if (i.sheet) {
      const mode = el('select', {}, ...[['auto', 'Jako tisk'], ['mono', 'Černobíle'], ['color', 'Barvy z výkresu']].map(([v, t]) => new Option(t, v, false, v === state.plot))); mode.setAttribute('aria-label', 'Barvy listu');
      mode.onchange = () => guard(() => { state.plot = mode.value; return compileLayout(true); });
      const s = i.sheet, m = [...new Set(s.viewports.map(v => 1000 / v[4] * s.unitsPerMm).filter(x => x > 0 && isFinite(x)).map(x => Number(x.toPrecision(3))))];
      kids.push(el('h2', { textContent: 'List' }), rows([['Papír', s.sizeMm[0] > 1 ? `${text(Math.round(s.sizeMm[0]))} × ${text(Math.round(s.sizeMm[1]))} mm` : 'neuvedený'], ...(m.length ? [['Výřezy, když je model v metrech', m.map(x => '1:' + x.toLocaleString('cs-CZ')).join(', ')]] : []), ['Tiskový styl', s.plotStyle || 'žádný']]), mode);
      if (i.missingPlotStyle) kids.push(el('p', { className: 'warn', textContent: `Chybí tiskový styl ${i.missingPlotStyle}. Přidej ho mezi svoje soubory, zatím jsou barvy z výkresu.` }));
    }
    const step = k => () => guard(() => { state.lts = k ? state.lts * k : 1; return compileLayout(true); });
    kids.push(el('h2', { textContent: 'Typy čar' }), el('p', { className: 'soft', textContent: `Měřítko ve výkresu (LTSCALE) ${num(state.summary.ltscale, 2)}` + (!i.sheet && state.summary.modelFactor !== 1 ? `, v modelu krát ${num(state.summary.modelFactor, 2)} podle měřítka popisků ${state.summary.annotationScale}` : '') + (state.lts !== 1 ? `. Teď zobrazené ${num(state.lts, 2)}krát` : '') + `. Tlačítka mění jen zobrazení, výkres ne.` }),
      el('div', { className: 'row' }, el('button', { textContent: 'Jemnější', onclick: step(.5) }), el('button', { textContent: 'Hrubší', onclick: step(2) }), el('button', { textContent: 'Původní', onclick: step(0) })));
    if (i.missingFonts.length) kids.push(el('h2', { textContent: 'Ve výkresu chybí písma' }), el('ul', {}, ...i.missingFonts.map(f => el('li', { textContent: f }))), el('p', { className: 'soft', textContent: 'Texty jsou zatím náhradním písmem. Značky v typech čar se bez svého SHX nekreslí.' }));
    const xr = Object.entries(i.skipped).filter(([k]) => /xref/i.test(k)), other = Object.entries(i.skipped).filter(([k]) => !/xref|paper-space viewport|is not plotted/i.test(k));
    kids.push(el('h2', { textContent: 'Připojené výkresy (xref)' }));
    if (state.xrefs.length) kids.push(el('ul', {}, ...state.xrefs.map(n => el('li', { textContent: n }))));
    kids.push(el('p', { className: 'soft', textContent: xr.length ? 'Některé připojené výkresy chybí. Vyber je tady.' : 'Tenhle výkres žádný chybějící xref nehlásí.' }));
    if (xr.length) kids.push(el('div', { className: 'row' }, el('button', { textContent: 'Přidat xrefy', onclick: () => $('pick-xref').click() })));
    if (i.simplifiedLinetypes) kids.push(el('p', { className: 'warn', textContent: 'Výkres je velký, čáry jsou proto kreslené plně bez typů čar.' }));
    if (i.pictures || i.fallbacks.length || other.length) kids.push(el('h2', { textContent: 'Co se nezobrazuje přesně' }), el('ul', {}, i.pictures ? el('li', { textContent: 'Rastrové obrázky: ' + i.pictures }) : null, ...i.fallbacks.map(k => el('li', { textContent: k + ': zjednodušeně' })), ...other.slice(0, 30).map(([k, n]) => el('li', { textContent: k + ' (' + n + '×)' }))));
  }
  kids.push(el('h2', { textContent: 'O aplikaci' }), el('p', { className: 'soft', textContent: 'Verze __VERSION__. Původní výkres aplikace nikdy nepřepíše, úpravy ukládá do nové kopie DWG. Poznámky, písma a kopie posledních výkresů zůstávají v zařízení. DWG čte knihovna acadrust (licence MPL 2.0), náhradní písmo je Liberation (OFL).' }));
  box.replaceChildren(...kids);
}
async function reloadFonts() { state.fonts = await fontStore.all(); await sendFonts(); if (state.summary) await compileLayout(true); else renderFile(); }

// ---- nástroje
function setTool(t) {
  state.tool = t; for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === t);
  if (t === 'edit' && state.layout) { hint('Úpravy se dělají v Modelu, přepni se na něj dole.'); return setTool('pick'); }
  if (state.picks.size) { state.picks = new Set(); applyMarks(); } state.editMode = 'pick'; if (t === 'edit' && state.selected >= 0) { state.picks = new Set([state.selected]); state.selected = -1; applyMarks(); }
  over.points = []; if (t !== 'pick' && state.three) setThree(false); renderBar(); view.redraw();
}
function renderBar() {
  const b = $('bar'), act = (t, f, on) => { const x = el('button', { textContent: t, onclick: f }); if (on != null) x.setAttribute('aria-pressed', on); return x; };
  b.hidden = !state.info || state.tool === 'pick'; if (b.hidden) return;
  if (state.tool === 'measure') {
    const m = over.measure(), u = m.paper ? ' mm na papíře' : unit(), n = over.points.length;
    const t = n < 2 ? (n ? 'Klepni na další bod' : 'Klepni na první bod, chytá se konců čar') : `Celkem ${num(m.total, m.paper ? 1 : 2)}${u}` + (n > 2 ? `, plocha ${num(m.area)}${m.paper ? ' mm²' : u ? ' m²' : ''}` : '') + (Math.abs(m.z) > 1e-4 ? `, převýšení ${num(m.z, 3)}${u}` + (n === 2 && m.total ? ` (${num(m.z / m.total * 1000, 1)} ‰)` : '') : '');
    b.replaceChildren(el('span', { className: 'result', textContent: t }), act('Zpět o bod', () => { over.points.pop(); renderBar(); view.redraw(); }), act('Nové měření', () => { over.points = []; renderBar(); view.redraw(); }));
  } else if (state.tool === 'edit') {
    renderEdit(b, act);
  } else {
    const mode = (m, t) => act(t, () => { state.noteMode = m; renderBar(); }, state.noteMode === m);
    b.replaceChildren(mode('draw', 'Pero'), mode('text', 'Text'), mode('erase', 'Guma'),
      ...INKS.map((k, i) => { const d = el('i'); d.style.background = k.css; const x = el('button', { className: 'ink', onclick: () => { state.ink = i; renderBar(); } }, d); x.setAttribute('aria-label', k.name); x.setAttribute('aria-pressed', state.ink === i); return x; }),
      act('Zpět', () => { over.notes.pop(); saveNotes(); }), act('Sdílet do CADu', () => guard(() => { if (!over.notes.length) return hint('Zatím tu není žádná poznámka.'); return share(new File([notesToDxf(over.notes)], base() + ' poznamky.dxf', { type: 'application/dxf' })); })));
  }
}
// ---- měřítko na displeji: iPad má 264 bodů na palec, tedy 132 bodů CSS (iPad mini a iPhone 163)
const pxPerMm = () => (Math.min(screen.width, screen.height) < 760 ? 163 : 132) / 25.4;
const unitMm = () => ({ 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 })[state.summary?.units] ?? 1000;
const SCALES = [50, 100, 200, 250, 500, 1000, 2000, 5000, 10000], PERCENT = [50, 100, 200, 400];
function showScale() {
  const s = $('scale'); s.hidden = !state.info || state.three; if (s.hidden) return;
  const sh = view.sheet, now = sh ? view.zoom * sh.unitsPerMm / pxPerMm() * 100 : unitMm() * pxPerMm() / view.zoom;
  const label = sh ? `List ${Math.round(now).toLocaleString('cs-CZ')} %` : '1 : ' + (now < 10 ? num(now, 1) : Number(now.toPrecision(now < 1000 ? 3 : 4)).toLocaleString('cs-CZ', { maximumFractionDigits: 0 }));
  if (s.options.length && s.dataset.sheet === String(!!sh)) { if (s.options[0].text !== label) s.options[0].text = label; s.selectedIndex = 0; return; }
  s.dataset.sheet = !!sh; s.replaceChildren(new Option(label, ''), ...(sh ? PERCENT.map(p => new Option(p === 100 ? '100 % (skutečná velikost)' : p + ' %', p)) : SCALES.map(n => new Option('1 : ' + n.toLocaleString('cs-CZ'), n))));
}
function pickScale() {
  const v = Number($('scale').value); if (!v) return;
  view.zoom = view.sheet ? v / 100 * pxPerMm() / view.sheet.unitsPerMm : unitMm() * pxPerMm() / v; $('scale').selectedIndex = 0; view.redraw();
}
// ---- úpravy: vždy jen v paměti, do souboru až jako nová kopie
const count = n => `Vybráno: ${n}`;
function renderEdit(b, act) {
  const label = t => el('span', { className: 'result', textContent: t }), m = state.editMode, n = state.picks.size;
  const go = mode => () => { state.editMode = mode; over.points = []; renderBar(); view.redraw(); };
  if (m === 'move' || m === 'copy') return b.replaceChildren(label(over.points.length ? 'Klepni, kam to patří' : 'Klepni na výchozí bod'), act('Zadat posun číslem', () => guard(async () => {
    const t = await askText('Posun na východ a na sever [m]', 'třeba 2,5; -1', true).done; if (!t) return; const v = t.split(/[;\s]+/).filter(Boolean).map(x => Number(x.replace(',', '.')));
    if (v.length !== 2 || v.some(x => !Number.isFinite(x))) return hint('Napiš dvě čísla oddělená středníkem, třeba 2,5; -1'); await shift(v[0], v[1]);
  })), act('Zrušit', go('pick')));
  if (m === 'line') return b.replaceChildren(label(`Hladina ${state.drawLayer}. ` + (over.points.length < 2 ? 'Klepej body čáry.' : 'Bodů: ' + over.points.length)), act('Změnit hladinu', () => guard(async () => { const l = await askLayer(); if (l) { state.drawLayer = l; renderBar(); } })), act('Zpět o bod', () => { over.points.pop(); renderBar(); view.redraw(); }),
    act('Hotovo', () => guard(() => finishLine(false))), act('Uzavřít', () => guard(() => finishLine(true))), act('Zrušit', go('pick')));
  if (m === 'text') return b.replaceChildren(label(`Hladina ${state.drawLayer}. Klepni, kde má text začínat.`), act('Změnit hladinu', () => guard(async () => { const l = await askLayer(); if (l) { state.drawLayer = l; renderBar(); } })), act('Zrušit', go('pick')));
  const draw = mode => () => guard(async () => { if (!state.drawLayer) state.drawLayer = await askLayer(); if (state.drawLayer) go(mode)(); });
  b.replaceChildren(...(n ? [label(count(n)), act('Posunout', go('move')), act('Kopírovat', go('copy')), act('Hladina', () => guard(async () => { const l = await askLayer(); if (l) await edit({ op: 'layer', layer: l }); })), act('Smazat', () => guard(() => edit({ op: 'delete' }))), act('Zrušit výběr', () => { state.picks = new Set(); applyMarks(); renderBar(); })]
    : [label('Klepni na prvky, které chceš upravit'), act('Nová čára', draw('line')), act('Nový text', draw('text'))]),
    ...(state.undo ? [act('Vrátit', () => guard(() => stepBack(true)))] : []), ...(state.redo ? [act('Znovu', () => guard(() => stepBack(false)))] : []), ...(state.dirty ? [act('Uložit kopii DWG', () => guard(saveCopy))] : []));
  if (state.dirty) b.lastChild.className = 'primary';
}
async function refresh(r, handles = []) {
  Object.assign(state, { undo: r.undo, redo: r.redo, summary: r.summary, dirty: true }); $('title').textContent = state.name + ' (upraveno)';
  const tool = state.tool; await compileLayout(true); state.tool = tool; state.editMode = 'pick';
  if (handles.length) state.picks = new Set(await ask('ids', { handles })); applyMarks(); renderBar();
}
async function edit(command) {
  if (!command.handles && state.picks.size) command.handles = await ask('handles', { ids: [...state.picks] });
  const r = await ask('edit', { command }), why = Object.entries(r.skipped).map(([k, n]) => `${n}× ${k}`).join(', ');
  if (r.done) await refresh(r, r.handles); if (why) hint('Neupraveno: ' + why + '.', 9000);
}
const stepBack = async back => refresh(await ask('step', { back }));
const shift = (dx, dy) => edit({ op: state.editMode, dx, dy });
const finishLine = async closed => { if (over.points.length < 2) return hint('Čára potřebuje aspoň dva body.'); await edit({ op: 'line', closed, layer: state.drawLayer, handles: [], points: over.points.map(p => [p[0], p[1]]) }); };
function askLayer() {
  const { d, i, list, done } = askText('Hladina', 'Hledat hladinu', false); let picked = '';
  const show = () => list.replaceChildren(...allLayers().filter(l => fold(l.name).includes(fold(i.value.trim())) && state.summary.layers.some(x => x.name === l.name)).slice(0, 200).map(l => el('button', { type: 'button', textContent: l.name, onclick: () => { picked = l.name; d.close(); } })));
  i.oninput = show; show(); return done.then(() => picked);
}
async function saveCopy() {
  busy('Ukládám a kontroluji DWG…'); const bytes = await ask('save').finally(() => busy('')), name = state.name.replace(/\.[^.]+$/, '').replace(/ úprava$/, '') + ' úprava.dwg';
  await recentStore.add(name, bytes.slice().buffer).catch(console.warn); state.dirty = false; renderBar();
  hint('Kopie je zkontrolovaná. Vyber Uložit do Souborů a pak OneDrive.', 9000); await share(new File([bytes], name, { type: 'application/octet-stream' }));
}
async function editTap(x, y) {
  if (state.editMode === 'pick') { const id = view.pick(x, y); if (id < 0) return; state.picks.has(id) ? state.picks.delete(id) : state.picks.add(id); applyMarks(); return renderBar(); }
  if (state.editMode === 'text') {
    const p = over.real(view.toWorld(x, y)), t = await askText('Nový text', 'Obsah textu', true).done; if (!t) return;
    const h = await askText('Výška textu [m]', 'na papíře 2,5 mm v 1 : 500 je 1,25', true).done, height = Number(h.replace(',', '.')); if (!(height > 0)) return hint('Výška textu musí být kladné číslo.');
    return edit({ op: 'text', at: [p[0], p[1]], text: t, height, layer: state.drawLayer, handles: [] });
  }
  over.addPoint(x, y); renderBar();
  if ((state.editMode === 'move' || state.editMode === 'copy') && over.points.length === 2) { const [a, b] = over.points; await shift(b[0] - a[0], b[1] - a[1]); }
}
function saveNotes() { view.redraw(); noteStore.put(noteKey(), over.notes).catch(e => hint('Poznámky se neuložily: ' + e.message)); }
function askText(title, placeholder, confirm) {
  const d = $('ask'), i = d.querySelector('input'), list = d.querySelector('.list'), ok = d.querySelector('[value=ok]');
  d.querySelector('h2').textContent = title; i.value = ''; i.placeholder = placeholder; list.replaceChildren(); ok.hidden = !confirm; i.oninput = null; d.returnValue = '';
  i.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (confirm) d.close('ok'); else i.blur(); } };
  d.showModal(); i.focus(); return { d, i, list, done: new Promise(r => d.addEventListener('close', () => r(d.returnValue === 'ok' ? i.value.trim() : ''), { once: true })) };
}
const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
async function find() {
  const all = await ask('texts'), { d, i, list } = askText('Hledat text ve výkresu', 'Š12, DN 300, parcela…', false);
  const show = () => {
    const q = fold(i.value.trim()); if (!q) { list.replaceChildren(el('p', { className: 'soft', textContent: `Ve výkresu je ${all.length} textů.` })); return; }
    const hit = all.filter(([, t]) => fold(t).includes(q)).sort((a, b) => a[1].length - b[1].length);
    list.replaceChildren(...hit.slice(0, 60).map(([id, t]) => el('button', { type: 'button', textContent: t, onclick: () => { d.close(); goTo(id); } })), el('p', { className: 'soft', textContent: hit.length ? (hit.length > 60 ? `Prvních 60 z ${hit.length}.` : `Nalezeno: ${hit.length}`) : 'Nic takového tu není.' }));
  };
  i.oninput = show; show();
}
function goTo(id) {
  const b = view.bounds(x => x === id); if (!b) return hint('Text je ve skryté části výkresu.');
  const w = Math.max(b[1][0] - b[0][0], b[1][1] - b[0][1], 1e-3) * 1.2; view.fit([b[0].map((v, k) => k < 2 ? v - w : v), b[1].map((v, k) => k < 2 ? v + w : v)]);
  over.spot = over.real(b[0].map((v, k) => (v + b[1][k]) / 2)); view.redraw(); setTimeout(() => { over.spot = null; view.redraw(); }, 4000);
}
let watch = null;
function locate() {
  const stop = () => { navigator.geolocation.clearWatch(watch); watch = null; over.place = null; $('gps').setAttribute('aria-pressed', false); view.redraw(); };
  if (watch != null) return stop();
  if (state.layout) return hint('Poloha se ukazuje v Modelu. Přepni se na něj dole.');
  const o = view.info.origin; if (!inSJTSK(o[0], o[1])) return hint('Výkres nejspíš není v S-JTSK se zápornými souřadnicemi, polohu do něj neumím umístit.', 9000);
  let first = true; $('gps').setAttribute('aria-pressed', true); hint('Zjišťuji polohu…');
  watch = navigator.geolocation.watchPosition(({ coords: c }) => {
    const [x, y] = toSJTSK(c.latitude, c.longitude, c.altitude ?? 250); over.place = { p: [x, y], accuracy: c.accuracy }; 
    if (first) { first = false; const l = over.local([x, y]), { min, max } = view.info, far = Math.max(min[0] - l[0], l[0] - max[0], min[1] - l[1], l[1] - max[1]); view.target = [l[0], l[1], view.target[2]]; if (view.zoom < 3) view.zoom = 3; hint(`Přesnost asi ${Math.round(c.accuracy)} m.` + (far > 200 ? ` Od výkresu jsi ${num(far / 1000, 1)} km.` : ''), 8000); }
    view.redraw();
  }, e => { stop(); hint(e.code === 1 ? 'Poloha není povolená. Zapni ji v Nastavení iPadu pro Safari a stránku.' : 'Polohu se nepodařilo zjistit.', 9000); }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
}
function shareImage() {
  view.draw(); const c = document.createElement('canvas'); c.width = view.canvas.width; c.height = view.canvas.height; const g = c.getContext('2d'); g.drawImage(view.canvas, 0, 0); g.drawImage(over.canvas, 0, 0);
  return new Promise((ok, no) => c.toBlob(b => b ? ok(share(new File([b], base() + '.png', { type: 'image/png' }))) : no(new Error('Obrázek se nevytvořil.')), 'image/png'));
}
async function renderRecent() {
  const list = await recentStore.all().catch(() => []), box = $('recent'); if (!list.length) return box.replaceChildren();
  box.replaceChildren(el('h2', { textContent: 'Naposledy otevřené (kopie v zařízení)' }), ...list.map(r => el('div', {},
    el('button', { onclick: () => guard(() => openDrawing(new File([r.data], r.name), true)) }, r.name, el('small', { textContent: 'Kopie z ' + new Date(r.at).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) })),
    el('button', { textContent: 'Smazat', onclick: () => guard(async () => { await recentStore.remove(r.name); await renderRecent(); }) }))));
}
function setThree(on, quiet) { state.three = on; view.set3d(on); $('v2d').setAttribute('aria-pressed', !on); $('v3d').setAttribute('aria-pressed', on); if (on) { if (state.tool !== 'pick') setTool('pick'); if (!quiet) hint('Jedním prstem otáčíš, dvěma posouváš a přibližuješ.'); } }

function showTab(n) { for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab === n); for (const t of ['layers', 'item', 'bim', 'file']) $('tab-' + t).hidden = t !== n; }
function renderAll() { renderLayers(); renderItem(); renderBim(); renderFile(); }

// ---- dotyk
function gestures(c) {
  const p = new Map(); let moved = 0, start = 0, multi = false, pen = false, ink = false;
  const pos = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const pair = () => { const [a, b] = [...p.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); p.set(e.pointerId, pos(e)); if (e.pointerType === 'pen') pen = true;
    const draws = state.tool === 'note' && state.noteMode !== 'text' && (e.pointerType !== 'touch' || !pen);
    if (p.size === 1 && draws) { ink = true; if (state.noteMode === 'draw') over.startStroke(...pos(e), state.ink); } else if (ink) { ink = false; over.endStroke(false); }
    if (p.size === 1) { moved = 0; start = performance.now(); multi = false; } else multi = true; });
  c.addEventListener('pointermove', e => {
    if (!p.has(e.pointerId)) return; const old = p.get(e.pointerId), now = pos(e), dx = now[0] - old[0], dy = now[1] - old[1];
    if (ink && p.size === 1) { moved += Math.hypot(dx, dy); p.set(e.pointerId, now); for (const q of e.getCoalescedEvents?.() ?? [e]) { if (state.noteMode === 'draw') over.moveStroke(...pos(q)); else if (over.erase(...pos(q))) saveNotes(); } return; }
    if (p.size === 1) {
      moved += Math.hypot(dx, dy); p.set(e.pointerId, now); if (moved < 8 || multi && moved < 14) return;
      const pan = !state.three || e.shiftKey || e.buttons & 6; pan ? view.pan(dx, dy) : view.orbit(dx, dy);
    } else if (p.size === 2) { const a = pair(); p.set(e.pointerId, now); const b = pair(); view.pan(b.x - a.x, b.y - a.y); if (a.d > 10 && b.d > 10) view.zoomAt(b.x, b.y, b.d / a.d); }
    else p.set(e.pointerId, now);
  });
  const end = e => { if (!p.delete(e.pointerId)) return;
    if (ink) { ink = false; if (state.noteMode === 'draw') { if (over.endStroke(e.type === 'pointerup')) saveNotes(); } else if (over.erase(...pos(e))) saveNotes(); return; }
    if (e.type === 'pointerup' && !multi && moved < 8 && performance.now() - start < 600) guard(() => tap(...pos(e))); if (p.size) moved = 0; };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  c.addEventListener('wheel', e => { e.preventDefault(); view.zoomAt(...pos(e), Math.exp(-e.deltaY * (e.ctrlKey ? .01 : .0015))); }, { passive: false });
  c.addEventListener('contextmenu', e => e.preventDefault());
  for (const t of ['gesturestart', 'gesturechange']) document.addEventListener(t, e => e.preventDefault(), { passive: false });
  document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
}
async function tap(x, y) {
  if (!state.info) return;
  if (state.tool === 'measure') { over.addPoint(x, y); renderBar(); return; }
  if (state.tool === 'edit') return editTap(x, y);
  if (state.tool === 'note') { if (state.noteMode !== 'text') return; const at = over.real(view.toWorld(x, y)).slice(0, 2), h = 15 / view.zoom, t = await askText('Poznámka', 'Text poznámky', true).done; if (t) { over.notes.push({ ink: state.ink, at, h, text: t }); saveNotes(); } return; }
  await select(x, y);
}
const picked = (id, act) => $(id).addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) guard(() => act(f)); });
const loaded = files => Promise.all(files.map(async f => ({ name: f.name, data: await f.arrayBuffer() })));

function main() {
  try { view = new View($('view')); } catch (e) { $('empty').querySelector('p').textContent = e.message; return; }
  over = new Overlay(view, $('over')); const drawOver = view.ondraw; view.ondraw = () => { drawOver(); showScale(); }; $('scale').onchange = pickScale;
  window.cadipad = { view, over, state };
  view.onlost = () => { hint('Zařízení uvolnilo grafickou paměť. Otevři výkres znovu.', 20000); };
  startWorker(); gestures($('view'));
  $('open').onclick = $('open2').onclick = () => $('pick-drawing').click();
  picked('pick-drawing', f => openDrawing(f[0]));
  picked('pick-fonts', async f => {
    const good = f.filter(x => /\.(shx|shp|ttf|otf|ctb)$/i.test(x.name)); if (good.length < f.length) hint('Beru jen soubory SHX, SHP, TTF, OTF a CTB.');
    if (!good.length) return; await fontStore.add(await loaded(good)); await reloadFonts();
  });
  picked('pick-xref', async f => { const files = await loaded(f); await ask('xref', { files }); state.xrefs = [...new Set([...state.xrefs, ...f.map(x => x.name)])]; await compileLayout(true); });
  $('fit').onclick = () => view.fit();
  $('v2d').onclick = () => setThree(false); $('v3d').onclick = () => state.three || setThree(true);
  $('bg').onclick = () => { view.light = !view.light; $('bg').textContent = view.light ? 'Tmavé pozadí' : 'Světlé pozadí'; view.redraw(); };
  for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
  $('find').onclick = () => state.info && guard(find); $('gps').onclick = () => state.info && locate(); $('share').onclick = () => state.info ? guard(shareImage) : hint('Nejdřív otevři výkres.');
  $('toggle').onclick = () => { const p = $('panel'); p.hidden = !p.hidden; $('toggle').setAttribute('aria-pressed', !p.hidden); };
  for (const b of document.querySelectorAll('nav button')) b.onclick = () => showTab(b.dataset.tab);
  const stage = $('stage'); stage.addEventListener('dragover', e => e.preventDefault()); stage.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) guard(() => openDrawing(f)); });
  addEventListener('beforeunload', e => { if (state.dirty) e.preventDefault(); });
  renderAll(); guard(reloadFonts); renderRecent();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => hint('Je stažená nová verze. Zavři aplikaci a otevři ji znovu.', 15000), { once: true });
    navigator.serviceWorker.register('sw.js').catch(console.warn);
  }
}
main();
