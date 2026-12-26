// Pás karet a nástroje. Každý nástroj říká, co potřebuje vybrat a které body čeká.
import { makePdf } from './pdf.js';
import { INKS, notesToDxf } from './dxf.js';
const I = {
  pick: 'M6 3l12 9-5.5 1L10 19z', measure: 'M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l3 3M13 6l2 2', note: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4', find: 'M15.5 15.5L21 21M10 17a7 7 0 100-14 7 7 0 000 14z', gps: 'M12 2v4M12 18v4M2 12h4M18 12h4M12 18a6 6 0 100-12 6 6 0 000 12z', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', three: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5', sun: 'M12 16a4 4 0 100-8 4 4 0 000 8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  line: 'M4 19l5-11 5 6 6-10', rect: 'M4 6h16v12H4z', circle: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 12h.01M12 12l5-5', arc: 'M4 18C4 10 10 4 20 5M4 18h.01M20 5h.01', point: 'M12 8v8M8 12h8M12 20a8 8 0 100-16 8 8 0 000 16z', hatch: 'M4 5h16v14H4zM4 13l8-8M6 19L20 5M14 19l6-6', block: 'M4 4h7v7H4zM13 13h7v7h-7zM13 7h7M16.500 3.500v7M4 17h7',
  move: 'M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3', copy: 'M8 8h12v12H8zM16 8V4H4v12h4', rotate: 'M19 8a8 8 0 10 1 6M20 3v5h-5', mirror: 'M12 3v18M9 7l-6 10h6zM15 7l6 10h-6z', scale: 'M4 20h7v-7H4zM11 4h9v9M20 4l-9 9', offset: 'M4 18C6 10 10 6 18 4M9 21c1-6 5-10 12-11', trim: 'M4 20L20 4M12 3v7M12 14v7M3 12h4', extend: 'M4 12h12M12 8l4 4-4 4M20 4v16', fillet: 'M4 20V12a8 8 0 018-8h8', explode: 'M12 12l7-7M12 12L5 5M12 12l7 7M12 12l-7 7M19 9V5h-4M5 9V5h4M19 15v4h-4M5 15v4h4', del: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', grip: 'M5 19L12 6l7 9M3 17h4v4H3zM10 4h4v4h-4zM17 13h4v4h-4z', props: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 100-4 2 2 0 000 4zM8 19a2 2 0 100-4 2 2 0 000 4z',
  text: 'M5 6V4h14v2M12 4v16M9 20h6', edittext: 'M4 5V4h10v1M9 4v14M7 18h4M14 20l1-4 5-5 2 2-5 5z', label: 'M4 20l5-9h11M4 20l1-5M4 20l4-3M12 7h7', dim: 'M4 5v14M20 5v14M4 12h16M7 9l-3 3 3 3M17 9l3 3-3 3', dimh: 'M4 4v9M20 9v4M4 16h16M7 13l-3 3 3 3M17 13l3 3-3 3', dimr: 'M12 20a8 8 0 100-16 8 8 0 000 16zM12 12l5.500-5.500M17.500 10V6.500H14', replace: 'M4 8h13l-3-3M20 16H7l3 3',
  layer: 'M12 4l9 5-9 5-9-5zM3 14l9 5 9-5', layeroff: 'M12 4l9 5-9 5-9-5zM4 20L20 4', only: 'M12 4l9 5-9 5-9-5zM9 19l2 2 5-4', all: 'M12 3l8 4-8 4-8-4zM4 12l8 4 8-4M4 16.500l8 4 8-4', plus: 'M12 4l9 5-9 5-9-5zM12 16v6M9 19h6', pdf: 'M6 3h9l4 4v14H6zM15 3v4h4M9 13h7M9 17h5', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01', save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6', undo: 'M9 6L4 11l5 5M4 11h10a6 6 0 016 6v1', redo: 'M15 6l5 5-5 5M20 11H10a6 6 0 00-6 6v1', cad: 'M4 20h16M7 16l9-12 3 2-9 12H7z',
};
const TABS = [
  ['Domů', [['pick', 'measure', 'note'], ['find', 'gps'], ['fit', 'three', 'light']]],
  ['Kreslit', [['line', 'rect', 'circle', 'arc', 'point'], ['hatch', 'block'], ['drawlayer']]],
  ['Upravit', [['move', 'copy', 'rotate', 'mirror', 'scale'], ['trim', 'extend', 'offset', 'fillet'], ['grip', 'explode', 'del'], ['props']]],
  ['Popisy', [['text', 'label', 'edittext', 'replace'], ['dim', 'dimh', 'dimv', 'dimr'], ['drawlayer']]],
  ['Hladiny', [['tolayer', 'layeroff', 'only', 'all'], ['newlayer', 'setlayer']]],
  ['Výstup', [['pdf', 'pdfall', 'image'], ['save', 'notes']]],
];
const COLORS = [['bylayer', 'Dle hladiny'], [1, 'Červená'], [2, 'Žlutá'], [3, 'Zelená'], [4, 'Azurová'], [5, 'Modrá'], [6, 'Purpurová'], [7, 'Černá / bílá'], [8, 'Šedá'], [30, 'Oranžová'], [32, 'Hnědá']];
const WEIGHTS = ['bylayer', 0.09, 0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1, 1.4, 2];
export const decimal = s => { const v = Number(String(s).trim().replace(/\s/g, '').replace(',', '.')); return String(s).trim() && Number.isFinite(v) ? v : NaN; };

export function createTools(A) {
  const { state, el, num, hint, ask, guard } = A, $ = id => document.getElementById(id), call = (method, ...args) => ask('call', { method, args });
  const over = () => A.over(), view = () => A.view(), space = () => state.layout || 'Model', xy = p => [p[0], p[1]], cz = v => String(Math.round(v * 1e6) / 1e6).replace('.', ',');
  state.tool = 'pick'; state.tab = 'Domů'; state.multi = false; state.ortho = false; state.phase = 'points';
  const handleOf = async id => (await ask('handles', { ids: [id] }))[0];
  const picked = async () => ask('handles', { ids: [...state.picks] });
  const layer = async () => state.drawLayer || (state.drawLayer = await A.askLayer());

  // ---- formulář
  function form(title, fields, ok = 'Použít', note = '') {
    const d = $('form'), box = d.querySelector('.fields'), inputs = []; d.querySelector('h2').textContent = title; d.querySelector('p').textContent = note; d.querySelector('p').hidden = !note; d.querySelector('[value=ok]').textContent = ok; d.returnValue = '';
    box.replaceChildren(...fields.map(f => {
      const i = f.options ? el('select', {}, ...f.options.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return new Option(t, v, false, String(v) === String(f.value ?? '')); })) : f.type === 'area' ? el('textarea', { value: f.value ?? '', rows: Math.min(6, Math.max(2, String(f.value ?? '').split('\n').length)) }) : f.type === 'check' ? el('input', { type: 'checkbox', checked: !!f.value }) : el('input', { type: 'text', value: f.value ?? '', placeholder: f.hint ?? '', autocomplete: 'off' });
      if (f.type === 'number') i.inputMode = 'text'; inputs.push(i); return el('label', { className: f.type === 'check' ? 'check' : '' }, ...(f.type === 'check' ? [i, f.label] : [el('span', { textContent: f.label }), i]));
    }));
    d.showModal(); const first = inputs.find(i => i.tagName !== 'SELECT' && i.type !== 'checkbox'); if (first) { first.focus(); first.select?.(); }
    return new Promise(done => d.addEventListener('close', () => {
      if (d.returnValue !== 'ok') return done(null); const out = {};
      for (let k = 0; k < fields.length; k++) { const f = fields[k], i = inputs[k]; let v = f.type === 'check' ? i.checked : i.value; if (f.type === 'number') { if (!v.trim() && f.optional) v = null; else { v = decimal(v); if (Number.isNaN(v) || f.positive && !(v > 0)) { hint(`${f.label}: napiš ${f.positive ? 'kladné ' : ''}číslo.`); return done(null); } } } out[f.key] = v; }
      done(out);
    }, { once: true }));
  }
  async function height() { if (!state.textHeight?.[space()]) { const h = await call('common_height', space()); (state.textHeight ??= {})[space()] = h || (state.layout ? 2.5 : 1); } return state.textHeight[space()]; }
  const keepHeight = h => { state.textHeight[space()] = h; };

  // ---- úpravy
  async function edit(command, { keep = false, quiet = false } = {}) {
    const c = { space: space(), ...command }; if (['trim', 'extend'].includes(c.op)) c.hidden = state.info.layers.filter(n => !state.vis.get(n));
    const r = await ask('edit', { command: c }), why = Object.entries(r.skipped).map(([k, n]) => `${n}× ${k}`).join(', ');
    if (r.done) await refresh(r, keep ? r.handles : []); if (why) hint((r.done ? 'Část přeskočena: ' : 'Neupraveno: ') + why + '.', 9000); else if (!r.done && !quiet) hint('Nic se nezměnilo.');
    return r;
  }
  async function refresh(r, handles = []) {
    Object.assign(state, { undo: r.undo, redo: r.redo, summary: r.summary, dirty: true }); const { tool, phase } = state;
    await A.compileLayout(true); state.tool = tool; state.phase = phase; over().points = []; over().grips = null;
    if (handles.length) state.picks = new Set(await ask('ids', { handles })); A.applyMarks(); A.renderSheets(); render();
  }
  const step = back => guard(async () => refresh(await ask('step', { back })));

  // ---- nástroje; pts = kolik bodů, sel = potřebuje výběr
  const draw = (label, icon, prompts, run, more = {}) => ({ label, icon, pts: prompts.length, prompts, run, draws: true, ...more });
  const change = (label, icon, prompts, run, more = {}) => ({ label, icon, sel: true, pts: prompts.length, prompts, run, ...more });
  const dimension = (label, icon, kind) => draw(label, icon, ['Klepni na první bod kóty', 'Klepni na druhý bod', 'Klepni, kde má kóta být'], async p => { const h = await height(); return edit({ op: 'dim', kind, a: xy(p[0]), b: xy(p[1]), at: xy(p[2]), height: h, layer: await layer() }); }, { size: true });
  const T = {
    pick: { label: 'Vybrat', icon: 'pick' }, measure: { label: 'Měřit', icon: 'measure', points: true }, note: { label: 'Poznámky', icon: 'note' },
    find: { label: 'Hledat', icon: 'find', now: A.find }, gps: { label: 'Kde jsem', icon: 'gps', now: A.locate, on: () => !!over().place },
    fit: { label: 'Celý výkres', icon: 'fit', now: () => view().fit() }, three: { label: '3D', icon: 'three', now: () => A.setThree(!state.three), on: () => state.three, off: () => !!state.layout }, light: { label: 'Pozadí', icon: 'sun', now: A.background, off: () => !!state.layout },
    line: { label: 'Čára', icon: 'line', draws: true, many: 2, prompts: ['Klepni na začátek čáry', 'Klepej další body'], run: async (p, closed) => edit({ op: 'line', closed: !!closed, points: p.map(xy), layer: await layer() }) },
    rect: draw('Obdélník', 'rect', ['Klepni na první roh', 'Klepni na protější roh'], async p => edit({ op: 'rect', a: xy(p[0]), b: xy(p[1]), layer: await layer() })),
    circle: draw('Kružnice', 'circle', ['Klepni na střed', 'Klepni na bod kružnice'], async (p, r) => edit({ op: 'circle', at: xy(p[0]), radius: r ?? Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), layer: await layer() }), { value: ['Zadat poloměr', 'Poloměr', 1] }),
    arc: draw('Oblouk', 'arc', ['Klepni na začátek oblouku', 'Klepni na bod uprostřed', 'Klepni na konec'], async p => edit({ op: 'arc', points: p.map(xy), layer: await layer() })),
    point: draw('Bod', 'point', ['Klepni, kde má bod být'], async p => edit({ op: 'point', at: xy(p[0]), layer: await layer() })),
    hatch: { label: 'Šrafa', icon: 'hatch', sel: true, prompts: [], ask: 'Klepni na uzavřené křivky nebo kružnice', run: async () => {
      const f = await form('Šrafa', [{ key: 'pattern', label: 'Výplň', options: [['solid', 'Plná'], ['lines', 'Šikmé čáry']] }, { key: 'spacing', label: 'Rozteč čar', type: 'number', positive: true, value: cz(await height()) }, { key: 'angle', label: 'Sklon čar [°]', type: 'number', value: '45' }, { key: 'color', label: 'Barva', options: COLORS }], 'Vyšrafovat'); if (!f) return;
      await edit({ op: 'hatch', ...f, color: aci(f.color), handles: await picked(), layer: await layer() }); setTool('pick'); } },
    block: draw('Blok', 'block', ['Klepni, kam blok patří'], async p => { const { name, scale, angle, attributes } = state.block; await edit({ op: 'insert', block: name, at: xy(p[0]), scale, angle, attributes, layer: await layer() }); }, { before: chooseBlock }),
    move: change('Posunout', 'move', ['Klepni na výchozí bod', 'Klepni, kam patří'], async p => edit({ op: 'move', dx: p[1][0] - p[0][0], dy: p[1][1] - p[0][1], handles: await picked() }, { keep: true }), { shift: true }),
    copy: change('Kopírovat', 'copy', ['Klepni na výchozí bod', 'Klepni, kam patří kopie'], async p => edit({ op: 'copy', dx: p[1][0] - p[0][0], dy: p[1][1] - p[0][1], times: state.times ?? 1, handles: await picked() }, { keep: true }), { shift: true, times: true }),
    rotate: change('Otočit', 'rotate', ['Klepni na střed otáčení'], async p => { const f = await form('Otočit', [{ key: 'angle', label: 'Úhel [°], kladný proti směru hodin', type: 'number', value: '90' }, { key: 'keep', label: 'Původní prvky nechat', type: 'check' }], 'Otočit'); if (f) await edit({ op: 'rotate', at: xy(p[0]), ...f, handles: await picked() }, { keep: true }); }),
    mirror: change('Zrcadlit', 'mirror', ['Klepni na první bod osy', 'Klepni na druhý bod osy'], async p => { const f = await form('Zrcadlit', [{ key: 'keep', label: 'Původní prvky nechat', type: 'check', value: true }], 'Zrcadlit'); if (f) await edit({ op: 'mirror', a: xy(p[0]), b: xy(p[1]), ...f, handles: await picked() }, { keep: true }); }),
    scale: change('Měřítko', 'scale', ['Klepni na bod, který zůstane na místě'], async p => { const f = await form('Změnit velikost', [{ key: 'factor', label: 'Kolikrát', type: 'number', positive: true, value: '2' }, { key: 'keep', label: 'Původní prvky nechat', type: 'check' }], 'Změnit'); if (f) await edit({ op: 'scale', at: xy(p[0]), ...f, handles: await picked() }, { keep: true }); }),
    trim: { label: 'Oříznout', icon: 'trim', ask: 'Klepej na kusy čar, které mají zmizet', hit: async (h, p) => edit({ op: 'trim', handle: h, at: xy(p) }) },
    extend: { label: 'Prodloužit', icon: 'extend', ask: 'Klepni na čáru blíž ke konci, který se má prodloužit', hit: async (h, p) => edit({ op: 'extend', handle: h, at: xy(p) }) },
    offset: { label: 'Odsadit', icon: 'offset', ask: 'Klepni na čáru', before: async () => { const f = await form('Rovnoběžka', [{ key: 'd', label: 'Vzdálenost', type: 'number', positive: true, value: cz(state.offset ?? 1) }], 'Dál'); if (f) state.offset = f.d; return !!f; }, title: () => `Vzdálenost ${num(state.offset)}`,
      hit: async (h, p) => { if (!state.first) { state.first = { h, p }; A.applyMarks(); return hint('Teď klepni na stranu, kam má rovnoběžka přijít.'); } }, second: async p => { const f = state.first; state.first = null; await edit({ op: 'offset', handle: f.h, at: xy(f.p), side: xy(p), distance: state.offset }); } },
    fillet: { label: 'Zaoblit', icon: 'fillet', ask: 'Klepni na dvě čáry, nebo na dva sousední úseky křivky', before: async () => { const f = await form('Zaoblení rohu', [{ key: 'r', label: 'Poloměr, 0 udělá ostrý roh', type: 'number', value: cz(state.radius ?? 0) }], 'Dál'); if (f) state.radius = Math.max(0, f.r); return !!f; }, title: () => `Poloměr ${num(state.radius)}`,
      hit: async (h, p) => { if (!state.first) { state.first = { h, p }; return hint('Teď klepni na druhou čáru.'); } const f = state.first; state.first = null; await edit({ op: 'fillet', handle: f.h, at: xy(f.p), handle2: h, at2: xy(p), radius: state.radius }); } },
    grip: { label: 'Body tvaru', icon: 'grip', ask: 'Klepni na čáru, text nebo blok', hit: async h => showGrips(h) },
    explode: { label: 'Rozložit', icon: 'explode', sel: true, prompts: [], run: async () => { await edit({ op: 'explode', handles: await picked() }, { keep: true }); setTool('pick'); } },
    del: { label: 'Smazat', icon: 'del', sel: true, prompts: [], run: async () => { await edit({ op: 'delete', handles: await picked() }); setTool('pick'); } },
    props: { label: 'Vlastnosti', icon: 'props', sel: true, prompts: [], run: async () => { await properties(); setTool('pick', true); } },
    text: draw('Text', 'text', ['Klepni, kde má text začínat'], async p => { const f = await form('Nový text', [{ key: 'text', label: 'Text', type: 'area' }, { key: 'height', label: 'Výška písma', type: 'number', positive: true, value: cz(await height()) }, { key: 'angle', label: 'Otočení [°]', type: 'number', value: '0' }], 'Vložit'); if (!f) return; keepHeight(f.height); await edit({ op: 'text', at: xy(p[0]), ...f, layer: await layer() }); }),
    label: draw('Odkaz', 'label', ['Klepni, kam má šipka ukazovat', 'Klepni, kde má být text'], async p => { const f = await form('Popis se šipkou', [{ key: 'text', label: 'Text', type: 'area' }, { key: 'height', label: 'Výška písma', type: 'number', positive: true, value: cz(await height()) }], 'Vložit'); if (!f) return; keepHeight(f.height); await edit({ op: 'label', points: p.map(xy), ...f, layer: await layer() }); }),
    edittext: { label: 'Změnit text', icon: 'edittext', ask: 'Klepni na text, blok nebo rozpisku', hit: async (h, p, id) => editText(h, id) },
    replace: { label: 'Nahradit', icon: 'replace', now: replaceText },
    dim: dimension('Kóta', 'dim', 'aligned'), dimh: dimension('Vodorovná', 'dimh', 'horizontal'), dimv: { ...dimension('Svislá', 'dimh', 'vertical'), turn: true },
    dimr: { label: 'Poloměr', icon: 'dimr', size: true, ask: 'Klepni na kružnici nebo oblouk', hit: async (h, p) => { const s = await height(); await edit({ op: 'dim', kind: 'radius', handle: h, at: xy(p), height: s, layer: await layer() }); } },
    drawlayer: { label: 'Kreslit do', icon: 'layer', now: async () => { const l = await A.askLayer(); if (l) { state.drawLayer = l; render(); } } },
    tolayer: { label: 'Přeřadit', icon: 'layer', sel: true, prompts: [], run: async () => { const l = await A.askLayer(); if (l) await edit({ op: 'layer', layer: l, handles: await picked() }, { keep: true }); setTool('pick', true); } },
    layeroff: { label: 'Vypnout', icon: 'layeroff', ask: 'Klepej na čáry, jejichž hladina se má vypnout', hit: async (h, p, id) => { const i = await ask('info', { id }); if (!i?.layer) return; state.vis.set(i.layer, false); A.applyLayers(); A.renderLayers(); hint(`Hladina ${i.layer} je vypnutá.`); } },
    only: { label: 'Jen tahle', icon: 'only', ask: 'Klepni na čáru, zůstane jen její hladina', hit: async (h, p, id) => { const i = await ask('info', { id }); if (!i?.layer) return; for (const n of state.vis.keys()) state.vis.set(n, n === i.layer); A.applyLayers(); A.renderLayers(); setTool('pick'); } },
    all: { label: 'Zapnout vše', icon: 'all', now: () => { for (const n of state.vis.keys()) state.vis.set(n, true); state.state = null; state.kinds.clear(); A.applyLayers(); A.renderLayers(); } },
    newlayer: { label: 'Nová', icon: 'plus', now: async () => { const f = await form('Nová hladina', [{ key: 'name', label: 'Název' }, ...await look(7, 'Continuous', 'default')], 'Vytvořit'); if (!f?.name.trim()) return; const r = await edit({ op: 'newlayer', name: f.name.trim(), color: aci(f.color), linetype: f.linetype, lineweight: mm(f.lineweight) }); if (r.done) { state.drawLayer = f.name.trim(); state.vis.set(state.drawLayer, true); render(); hint(`Kreslí se do hladiny ${state.drawLayer}.`); } } },
    setlayer: { label: 'Nastavení', icon: 'props', now: async () => { const n = await A.askLayer(); if (!n) return; const s = state.summary.layers.find(l => l.name === n), f = await form('Hladina ' + n, [{ key: 'name', label: 'Název', value: n }, ...await look('', s?.linetype, '', true)], 'Uložit'); if (!f) return;
      const ops = [{ op: 'setlayer', name: n, color: aci(f.color), linetype: f.linetype || null, lineweight: mm(f.lineweight) }]; if (f.name.trim() && f.name.trim() !== n && n !== '0') ops.push({ op: 'renamelayer', from: n, to: f.name.trim() }); await edit({ op: 'batch', ops }); } },
    pdf: { label: 'PDF', icon: 'pdf', now: () => pdf(false) }, pdfall: { label: 'Všechny listy', icon: 'pdf', now: () => pdf(true), off: () => !state.summary?.layouts.length }, image: { label: 'Obrázek', icon: 'image', now: A.shareImage },
    save: { label: 'Kopie DWG', icon: 'save', now: A.saveCopy }, notes: { label: 'Poznámky DXF', icon: 'cad', now: () => over().notes.length ? A.share(new File([notesToDxf(over().notes)], A.base() + ' poznamky.dxf', { type: 'application/dxf' })) : hint('Zatím tu není žádná poznámka.') },
  };
  const aci = v => v === '' || v == null ? null : v === 'bylayer' ? v : Number(v), mm = v => v === '' || v == null ? null : ['bylayer', 'default'].includes(v) ? v : Number(v);
  async function look(color, linetype, weight, same = false) {
    const types = JSON.parse(await call('list_linetypes')).filter(t => !/^by(layer|block)$/i.test(t) && !t.includes('|')).sort((a, b) => a.localeCompare(b, 'cs')), no = [['', 'Beze změny']];
    return [{ key: 'color', label: 'Barva', value: color, options: [...(same ? no : []), ...COLORS.slice(1)] }, { key: 'linetype', label: 'Typ čáry', value: linetype, options: [...(same ? no : []), ...types] }, { key: 'lineweight', label: 'Tloušťka [mm]', value: weight, options: [...(same ? no : []), ['default', 'Výchozí'], ...WEIGHTS.slice(1).map(w => [w, num(w)])] }];
  }
  async function properties() {
    const no = ['', 'Beze změny'], types = JSON.parse(await call('list_linetypes')).filter(t => !/^by(layer|block)$/i.test(t) && !t.includes('|')).sort((a, b) => a.localeCompare(b, 'cs'));
    const f = await form(`Vlastnosti, vybráno ${state.picks.size}`, [{ key: 'layer', label: 'Hladina', options: [no, ...state.summary.layers.map(l => l.name).sort((a, b) => a.localeCompare(b, 'cs'))] }, { key: 'color', label: 'Barva', options: [no, ...COLORS] }, { key: 'linetype', label: 'Typ čáry', options: [no, ['bylayer', 'Dle hladiny'], ...types] }, { key: 'lineweight', label: 'Tloušťka [mm]', options: [no, ['bylayer', 'Dle hladiny'], ...WEIGHTS.slice(1).map(w => [w, num(w)])] }, { key: 'ltscale', label: 'Měřítko typu čáry', type: 'number', positive: true, optional: true, hint: 'beze změny' }, { key: 'textheight', label: 'Výška textu', type: 'number', positive: true, optional: true, hint: 'beze změny' }]);
    if (!f) return; const c = { op: 'props', handles: await picked() }; if (f.layer) c.layer = f.layer; if (f.color) c.color = aci(f.color); if (f.linetype) c.linetype = f.linetype; if (f.lineweight) c.lineweight = mm(f.lineweight); if (f.ltscale) c.ltscale = f.ltscale; if (f.textheight) c.textheight = f.textheight;
    if (Object.keys(c).length > 2) await edit(c, { keep: true });
  }
  async function chooseBlock() {
    const list = JSON.parse(await call('list_blocks')).filter(b => !b.xref && b.entities); if (!list.length) { hint('Výkres nemá žádný blok, který by šel vložit.'); return false; }
    const f = await form('Vložit blok', [{ key: 'name', label: 'Blok', value: state.block?.name, options: list.map(b => [b.name, b.name + (b.used ? ` (${b.used}×)` : '')]) }, { key: 'scale', label: 'Měřítko', type: 'number', positive: true, value: cz(state.block?.scale ?? 1) }, { key: 'angle', label: 'Otočení [°]', type: 'number', value: '0' }], 'Dál'); if (!f) return false;
    const tags = list.find(b => b.name === f.name).tags; let attributes = {}; if (tags.length) { const a = await form('Atributy bloku ' + f.name, tags.map(t => ({ key: t, label: t })), 'Dál'); if (!a) return false; attributes = Object.fromEntries(Object.entries(a).filter(([, v]) => v)); }
    state.block = { ...f, attributes }; return true;
  }
  async function editText(h) {
    let rows = JSON.parse(await call('list_texts', JSON.stringify({ handle: h }))), note = '';
    if (!rows.length) {
      const [i] = JSON.parse(await call('select_where', JSON.stringify({ handle: h }))); if (i?.kind !== 'Insert') return hint('Tady žádný text není.');
      rows = JSON.parse(await call('list_texts', JSON.stringify({ space: 'blok:' + i.block }))); if (!rows.length) return hint(`Blok ${i.block} žádný text nemá.`); note = `Text je uvnitř bloku ${i.block}. Změní se všude, kde je blok vložený.`;
    }
    const f = await form('Změnit text', rows.slice(0, 40).map((r, k) => ({ key: k, label: r.tag ?? (rows.length > 1 ? `Text ${k + 1}` : 'Text'), type: 'area', value: r.text })), 'Změnit', note); if (!f) return;
    const ops = rows.slice(0, 40).flatMap((r, k) => f[k] !== r.text ? [{ op: 'settext', handle: r.handle, tag: r.tag, text: f[k] }] : []); if (ops.length) await edit({ op: 'batch', ops });
  }
  async function replaceText() {
    const f = await form('Nahradit text', [{ key: 'find', label: 'Najít' }, { key: 'with', label: 'Nahradit za' }, { key: 'where', label: 'Kde', options: [['here', state.layout ? 'Na tomhle listu' : 'V modelu'], ['layouts', 'Na všech listech'], ['*', 'V celém výkresu i v blocích']] }, { key: 'whole', label: 'Jen celá slova', type: 'check' }], 'Nahradit'); if (!f?.find) return;
    const r = await edit({ op: 'replace', find: f.find, with: f.with, whole: f.whole, where: { space: f.where === 'here' ? space() : f.where } }, { quiet: true }); if (r.done) hint(`Upraveno textů: ${r.done}.`); else if (!Object.keys(r.skipped).length) hint('Takový text tu není. Velikost písmen musí sedět.');
  }
  async function showGrips(h) { const g = JSON.parse(await call('grips', h)); if (!g.length) { over().grips = null; return hint('Tenhle prvek za body upravit nejde.'); } over().grips = { h, points: g, active: -1 }; view().redraw(); render(); }

  // ---- PDF
  const css = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  async function inkOf(notes, mmUnit) {
    const out = []; for (const n of notes) { const color = css(INKS[n.ink]?.css ?? '#e5261f'), o = view().info.origin;
      if (n.line) out.push({ color, mm: .5, line: n.line.map(p => [p[0] - o[0], p[1] - o[1]]) });
      else { const t = await call('outline', n.text), v = new Array(t.length); for (let i = 0; i < t.length; i += 2) { v[i] = n.at[0] - o[0] + t[i] * n.h; v[i + 1] = n.at[1] - o[1] + t[i + 1] * n.h; } out.push({ color, triangles: v }); } }
    return out;
  }
  async function pdf(all) {
    const page = async () => ({ info: view().info, ...view().data, states: [...view().states], notes: await inkOf(over().notes) }), pages = []; let title = A.base();
    if (all) {
      const back = state.layout, keep = { t: [...view().target], z: view().zoom, o: [...view().info.origin] };
      try { for (const n of state.summary.layouts) { A.busy(`Připravuji list ${n}…`); state.layout = n; await A.compileLayout(false, true); pages.push(await page()); } } finally { state.layout = back; await A.compileLayout(); view().target = keep.t.map((v, i) => v + keep.o[i] - view().info.origin[i]); view().zoom = keep.z; view().redraw(); A.renderSheets(); render(); }
      title = state.name.replace(/\.[^.]+$/, '');
    } else if (state.layout) pages.push(await page());
    else {
      const f = await form('PDF z modelu', [{ key: 'paper', label: 'Papír', options: [['420x297', 'A3 na šířku'], ['297x420', 'A3 na výšku'], ['297x210', 'A4 na šířku'], ['210x297', 'A4 na výšku'], ['841x594', 'A1 na šířku'], ['594x420', 'A2 na šířku']] }, { key: 'scale', label: 'Měřítko', options: [['', 'Podle toho, co je vidět'], ...[50, 100, 200, 250, 500, 1000, 2000].map(n => [n, '1 : ' + num(n, 0)])] }], 'Vytvořit PDF', 'Střed papíru bude tam, kde je teď střed obrazovky.'); if (!f) return;
      const [w, h] = f.paper.split('x').map(Number), v = view(), perMm = f.scale ? Number(f.scale) / A.unitMm() : Math.max(v.canvas.clientWidth / v.zoom / w, v.canvas.clientHeight / v.zoom / h), [x, y] = v.target;
      pages.push({ ...await page(), rect: [x - w / 2 * perMm, y - h / 2 * perMm, x + w / 2 * perMm, y + h / 2 * perMm], unitsPerMm: perMm });
    }
    A.busy('Skládám PDF…'); let bytes; try { bytes = await makePdf(pages, title); } finally { A.busy(''); }
    await A.share(new File([bytes], title + '.pdf', { type: 'application/pdf' }));
  }

  // ---- výběr
  async function similar() {
    const [h] = await ask('handles', { ids: [...state.picks].slice(-1) }), [i] = JSON.parse(await call('select_where', JSON.stringify({ handle: h }))); if (!i) return;
    const list = JSON.parse(await call('select_where', JSON.stringify({ space: i.space, layer: i.layer, kind: i.kind, ...(i.block ? { block: i.block } : {}) }))); state.picks = new Set(await ask('ids', { handles: list.map(x => x.handle) })); A.applyMarks(); render();
  }
  function box(a, b) { const l = over().local(a), m = over().local(b); for (const id of view().within([l[0], l[1], m[0], m[1]], m[0] < l[0])) state.picks.add(id); A.applyMarks(); }

  // ---- průběh nástroje
  function setTool(id, keepPicks) {
    const t = T[id]; if (!t) return; const had = state.picks.size; state.phase = t.sel && !had ? 'select' : 'points'; state.tool = id; state.first = null; over().points = []; over().aim = null; over().grips = null; state.window = false;
    if (id !== 'pick' && !t.sel) { state.picks = new Set(); state.selected = -1; A.applyMarks(); } else if (id === 'pick' && !keepPicks && had && !state.multi) A.applyMarks();
    if (t.sel && !had) state.multi = true; else if (id === 'pick') state.multi = false;
    if (id !== 'pick' && state.three) A.setThree(false); render(); view().redraw();
  }
  async function start(id) {
    const t = T[id]; if (!state.info || t.off?.()) return; if (t.now) { await t.now(); return render(); }
    if (t.before && !await t.before()) return; if (t.draws || ['dimr'].includes(id)) { if (!await layer()) return; }
    setTool(id); if (t.sel && state.phase === 'points' && !t.pts) await t.run();
  }
  async function ready() { const t = T[state.tool]; if (!state.picks.size) return hint('Nejdřív klepni aspoň na jeden prvek.'); state.phase = 'points'; state.multi = false; render(); if (!t.pts) await t.run(); }
  const wantsPoint = () => { const t = T[state.tool]; return !!state.info && !state.three && (state.window || t.points || state.phase === 'points' && !!(t.pts || t.many) || !!state.first && !!t.second || (over().grips?.active ?? -1) >= 0 || !!state.adding); };
  function aimAt(x, y, reach) {
    const s = view().snap(x, y, reach); let p = over().real(s.p), kind = s.kind; const last = over().points.at(-1);
    if (state.ortho && last && kind !== 'end' && kind !== 'center') { p = Math.abs(p[0] - last[0]) > Math.abs(p[1] - last[1]) ? [p[0], last[1], p[2]] : [last[0], p[1], p[2]]; kind = 'free'; }
    return { p, kind };
  }
  async function place(p) {
    const t = T[state.tool], o = over();
    if (state.window) { o.points.push(p); if (o.points.length < 2) { render(); return view().redraw(); } const [a, b] = o.points; o.points = []; state.window = false; box(a, b); return render(); }
    if (o.grips?.active >= 0) { const g = o.grips; await edit({ op: 'grip', handle: g.h, index: g.active, to: xy(p) }); return showGrips(g.h); }
    if (state.adding) { const g = o.grips; state.adding = false; await edit({ op: 'vertex_add', handle: g.h, at: xy(p) }); return showGrips(g.h); }
    if (state.first && t.second) return t.second(p);
    o.points.push(p); view().redraw(); render(); if (t.pts && o.points.length >= t.pts) await finish();
  }
  async function finish(value) { const t = T[state.tool], p = over().points; try { await t.run(p, value); } finally { over().points = []; if (t.sel) setTool('pick', true); else { render(); view().redraw(); } } }
  async function tap(x, y) {
    const t = T[state.tool], o = over();
    if (o.grips && !(o.grips.active >= 0) && !state.adding) { const k = o.grips.points.findIndex(g => { const s = o.screen(g); return Math.hypot(s[0] - x, s[1] - y) < 24; }); if (k >= 0) { o.grips.active = k; render(); return view().redraw(); } }
    if (wantsPoint()) return place(aimAt(x, y).p);
    const id = view().pick(x, y);
    if (state.phase === 'select') { if (id < 0) return; state.picks.has(id) ? state.picks.delete(id) : state.picks.add(id); A.applyMarks(); return render(); }
    if (state.tool === 'pick') {
      if (state.multi) { if (id >= 0) state.picks.has(id) ? state.picks.delete(id) : state.picks.add(id); A.applyMarks(); return render(); }
      state.picks = new Set(id < 0 ? [] : [id]); render(); return A.select(x, y, id);
    }
    if (t.hit) { if (id < 0) return hint('Tady nic není, zkus klepnout blíž k čáře.'); const h = await handleOf(id); if (h) await t.hit(h, o.real(view().toWorld(x, y)), id); render(); }
  }

  // ---- pás karet a spodní lišta
  const svg = (name, turn) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 24 24'); p.setAttribute('d', I[name]); if (turn) p.setAttribute('transform', 'rotate(90 12 12)'); s.append(p); return s; };
  function render() {
    $('ribbon').hidden = $('undo').hidden = $('redo').hidden = $('savecopy').hidden = !state.info; $('undo').disabled = !state.undo; $('redo').disabled = !state.redo; $('savecopy').disabled = !state.dirty;
    $('tabs').hidden = !state.info; $('tabs').replaceChildren(...TABS.map(([n]) => { const b = el('button', { textContent: n }); b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', state.tab === n); b.onclick = () => { state.tab = state.tab === n ? '' : n; render(); }; return b; }));
    const tab = TABS.find(([n]) => n === state.tab); if (!tab) $('ribbon').hidden = true;
    $('ribbon').replaceChildren(...(tab?.[1] ?? []).map(g => el('div', { className: 'tools' }, ...g.map(id => { const t = T[id], b = el('button', { disabled: !!t.off?.() }, svg(t.icon, t.turn), id === 'drawlayer' ? state.drawLayer || 'Vybrat hladinu' : t.label); if (id === 'drawlayer') b.className = 'wide'; b.dataset.tool = id; b.setAttribute('aria-pressed', state.tool === id && !t.now || !!t.on?.()); b.onclick = () => guard(() => start(id)); return b; }))));
    bar(); requestAnimationFrame(() => view().resize());
  }
  function bar() {
    const b = $('bar'), act = (t, f, on) => { const x = el('button', { textContent: t, onclick: () => guard(f) }); if (on != null) x.setAttribute('aria-pressed', on); return x; }, label = t => el('span', { className: 'result', textContent: t }), o = over(), n = o.points.length, t = T[state.tool], out = [];
    const clear = () => { state.picks = new Set(); state.selected = -1; A.applyMarks(); render(); }, windowed = act('Vybrat oknem', () => { state.window = !state.window; o.points = []; if (state.window) hint('Klepni na dva rohy. Zleva doprava vybere jen to, co je celé uvnitř, zprava doleva i to, co okno protíná.', 9000); render(); }, state.window), ortho = act('Kolmo', () => { state.ortho = !state.ortho; bar(); }, state.ortho);
    if (!state.info) { b.hidden = true; return; } const quit = act('Konec', () => setTool('pick', true));
    if (state.tool === 'measure') out.push(...A.measureBar(label, act), ortho, quit); else if (state.tool === 'note') out.push(...A.noteBar(act), quit);
    else if (state.tool === 'pick') {
      if (state.window) out.push(label(n ? 'Klepni na protější roh' : 'Klepni na první roh'), act('Zrušit', () => { state.window = false; o.points = []; render(); }));
      else { out.push(label(state.picks.size ? `Vybráno: ${state.picks.size}` : state.multi ? 'Klepej na prvky' : '')); if (state.picks.size) out.push(act('Podobné', similar), act('Změnit text', async () => { const h = await handleOf([...state.picks].at(-1)); if (h) await editText(h); })); out.push(act('Vybírat víc', () => { state.multi = !state.multi; render(); }, state.multi), windowed); if (state.picks.size) out.push(act('Zrušit výběr', clear)); if (!state.picks.size && !state.multi) { b.hidden = true; return; } }
    } else if (state.phase === 'select') out.push(label(state.window ? (n ? 'Klepni na protější roh' : 'Klepni na první roh') : state.picks.size ? `Vybráno: ${state.picks.size}` : t.ask ?? 'Klepni na prvky'), windowed, ...(state.picks.size ? [act('Pokračovat', ready)] : []), act('Zrušit', () => { clear(); setTool('pick'); }));
    else if (o.grips) {
      const g = o.grips; out.push(label(state.adding ? 'Klepni, kde má nový bod být' : g.active >= 0 ? 'Klepni, kam bod patří. Podržením prstu míříš přesně.' : 'Klepni na čtvereček, který chceš posunout'));
      if (g.points.length > 1 && !state.adding && g.active < 0) out.push(act('Přidat bod', () => { state.adding = true; render(); })); if (g.active >= 0 && g.points.length > 2) out.push(act('Smazat bod', async () => { await edit({ op: 'vertex_del', handle: g.h, index: g.active }); return showGrips(g.h); }));
      out.push(act('Jiný prvek', () => { o.grips = null; state.adding = false; view().redraw(); render(); }), quit);
    } else {
      const prompt = t.ask && !t.pts ? (state.first ? (t.second ? 'Klepni na stranu, kam patří' : 'Klepni na druhou čáru') : t.ask) : t.prompts?.[Math.min(n, t.prompts.length - 1)] ?? ''; out.push(label((t.title ? t.title() + '. ' : '') + prompt));
      if (t.pts || t.many) out.push(act('Zadat číslem', () => typed(t))); if (t.value && n === t.value[2]) out.push(act(t.value[0], async () => { const f = await form(t.label, [{ key: 'v', label: t.value[1], type: 'number', positive: true }], 'Nakreslit'); if (f) await finish(f.v); }));
      if (t.times) out.push(act(`Počet: ${state.times ?? 1}`, async () => { const f = await form('Kopírovat víckrát', [{ key: 'n', label: 'Počet kopií v řadě za sebou', type: 'number', positive: true, value: state.times ?? 1 }]); if (f) state.times = Math.round(f.n); bar(); }));
      if (t.size) out.push(act(`Písmo ${num(await_height())}`, async () => { const f = await form('Výška písma kót', [{ key: 'h', label: 'Výška', type: 'number', positive: true, value: cz(await height()) }]); if (f) keepHeight(f.h); bar(); }));
      if (t.pts > 1 || t.many) out.push(ortho); if (n) out.push(act('Zpět o bod', () => { o.points.pop(); render(); view().redraw(); }));
      if (t.many && n >= t.many) out.push(act('Dokončit', () => finish(false))); if (t.many && n > 2) out.push(act('Uzavřít', () => finish(true)));
      out.push(quit);
    }
    b.hidden = false; b.replaceChildren(...out);
  }
  const await_height = () => { if (state.textHeight?.[space()]) return state.textHeight[space()]; height().then(bar); return 0; };
  async function typed(t) {
    const last = over().points.at(-1), f = await form(last ? 'Další bod' : t.shift ? 'Posun' : 'Souřadnice bodu', [{ key: 'v', label: last || t.shift ? 'Posun X; Y, nebo délka<úhel' : 'X; Y', hint: last || t.shift ? '2,5; -1 nebo 12,5<90' : '-742100,5; -1043200,2' }], 'Zadat'); if (!f) return;
    const polar = f.v.split('<'), v = (polar.length === 2 ? polar : f.v.split(/[;\s]+/).filter(Boolean)).map(decimal); if (v.length !== 2 || v.some(Number.isNaN)) return hint('Napiš dvě čísla oddělená středníkem, třeba 2,5; -1, nebo délku a úhel, třeba 12,5<90.', 8000);
    const d = polar.length === 2 ? [v[0] * Math.cos(v[1] * Math.PI / 180), v[0] * Math.sin(v[1] * Math.PI / 180)] : v; if (last) return place([last[0] + d[0], last[1] + d[1], last[2]]);
    if (t.shift) { over().points = [[0, 0, 0]]; return place([d[0], d[1], 0]); } return place([d[0], d[1], 0]);
  }
  return { render, bar, setTool, start, tap, place, aimAt, wantsPoint, step, edit, refresh, form };
}
