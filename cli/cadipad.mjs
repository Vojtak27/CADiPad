#!/usr/bin/env node
// CADiPad v příkazovém řádku: soupisy, hromadné úpravy a PDF z DWG. Bez instalace a bez sítě.
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const HERE = dirname(fileURLToPath(import.meta.url)), at = p => [join(HERE, p), join(HERE, '../web', p)].find(existsSync);
const HELP = `cadipad <příkaz> <soubor.dwg | složka>… [volby]

  info                         listy, hladiny, počty prvků, jednotky
  texts  [--where JSON]        všechny texty i v listech a blocích (JSON)
  find   --where JSON          prvky podle podmínek (JSON)
  blocks                       bloky, počet vložení a značky atributů
  edit   --ops soubor.json     provede úpravy, uloží novou kopii a vypíše, co se změnilo
         [--from zdroj.dwg]    výkres, ze kterého se přenášejí bloky (import_block, import)
         [--out složka]        kam uložit (jinak vedle originálu s příponou „ úprava“)
         [--dry]               jen ukáže změny, nic neuloží
  diff   nový.dwg --with starý.dwg
  pdf    [--layout NÁZEV]…     vektorové PDF; bez --layout všechny listy; --layout Model je model
         [--mono | --color]    černobíle / barvy výkresu, jinak podle tiskového stylu
         [--out složka] [--fonts složka]   vlastní SHX, TTF a CTB
Volba --brief zkrátí výpis. Originál se nikdy nepřepíše.`;
const args = process.argv.slice(2), command = args.shift(), files = [], o = { layout: [] };
while (args.length) { const a = args.shift(); if (!a.startsWith('--')) { files.push(a); continue; } const k = a.slice(2); if (['dry', 'mono', 'color', 'brief', 'force'].includes(k)) o[k] = true; else { const v = args.shift(); if (v == null) fail(`Volba --${k} čeká hodnotu.`); k === 'layout' ? o.layout.push(v) : o[k] = v; } }
function fail(t) { console.error(t); process.exit(2); }
if (!command || command === 'help' || !files.length) { console.log(HELP); process.exit(command && command !== 'help' ? 2 : 0); }
const walk = p => statSync(p).isDirectory() ? readdirSync(p).sort().flatMap(n => n.startsWith('.') ? [] : walk(join(p, n))) : [p];
const inputs = files.flatMap(f => { if (!existsSync(f)) fail(`Soubor ${f} neexistuje.`); return statSync(f).isDirectory() ? walk(f).filter(x => /\.(dwg|dxf)$/i.test(x)).map(x => [x, f]) : [[f, dirname(f)]]; });
if (!inputs.length) fail('Žádný DWG ani DXF jsem nenašel.');
const { default: init, initSync, Cad } = await import(at('pkg/cadipad_core.js')); initSync({ module: readFileSync(at('pkg/cadipad_core_bg.wasm')) });
const json = (t, name) => { try { return JSON.parse(t); } catch (e) { fail(`${name} není platný JSON: ${e.message}`); } };
const where = o.where ? o.where : '{}'; json(where, '--where');
const print = v => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, o.brief ? 0 : 1));
const target = (file, root, ext, tail = '') => { const name = basename(file, extname(file)) + tail + ext; if (!o.out) return join(dirname(file), name); const p = join(o.out, relative(root, dirname(file)), name); mkdirSync(dirname(p), { recursive: true }); return p; };
const act = {
  info: (cad, s) => ({ rozvrzeni: s.layouts, jednotky: s.units, meritkoPopisku: s.annotationScale, telesa: s.solids, bim: s.bim, prostory: JSON.parse(cad.list_spaces()), hladiny: s.layers.filter(l => !o.brief || l.count).map(l => `${l.name}${l.count ? ` (${l.count})` : ''}${l.on ? '' : ' vypnutá'}${l.locked ? ' zamčená' : ''}`) }),
  texts: cad => { const t = JSON.parse(cad.list_texts(where)); return o.brief ? t.map(x => [x.handle, x.space, x.layer, x.tag, x.text].filter(v => v != null).join(' | ')).join('\n') : t; },
  find: cad => JSON.parse(cad.select_where(where)), blocks: cad => JSON.parse(cad.list_blocks()),
  diff: cad => JSON.parse(cad.compare(new Uint8Array(readFileSync(o.with ?? fail('Chybí --with starý.dwg.'))))),
  edit: (cad, s, file, root, bytes) => {
    if (o.from) cad.load_source(new Uint8Array(readFileSync(o.from)));
    let ops = json(readFileSync(o.ops ?? fail('Chybí --ops soubor.json.'), 'utf8'), o.ops); if (!Array.isArray(ops)) ops = ops.ops ?? [ops];
    // {soubor}, {soubor:3} a podobně: název souboru, nebo jeho část mezi mezerami a podtržítky.
    const name = basename(file, extname(file)), part = name.split(/[\s_]+/), fill = v => typeof v === 'string' ? v.replace(/\{soubor(?::(\d+))?\}/g, (_, i) => i ? part[i - 1] ?? '' : name) : Array.isArray(v) ? v.map(fill) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)])) : v;
    const r = JSON.parse(cad.edit(JSON.stringify({ op: 'batch', ops: fill(ops) }))), empty = r.steps.map((n, i) => n ? null : i + 1).filter(Boolean);
    const saved = cad.save(), check = new Cad(); check.open(saved.slice()); const d = JSON.parse(check.compare(bytes)); check.free();
    const out = { upraveno: r.done, bezUcinku: empty.length ? 'kroky ' + empty.join(', ') : undefined, preskoceno: Object.keys(r.skipped).length ? r.skipped : undefined, zmeneno: d.changed, pridano: d.added, odstraneno: d.removed, hladiny: { pridane: d.layersAdded, zrusene: d.layersRemoved, zmenene: d.layersChanged }, beze_zmeny: d.same };
    if (o.brief) for (const k of ['zmeneno', 'pridano', 'odstraneno']) out[k] = out[k].length;
    if (r.done && !o.dry) { const p = target(file, root, '.dwg', o.out ? '' : ' úprava'); if (inputs.some(([f]) => resolve(f) === resolve(p))) fail(`${p} by přepsal originál, zvol jinou složku --out.`); writeFileSync(p, saved); out.ulozeno = p; }
    return out;
  },
  pdf: async (cad, s, file, root) => {
    const { makePdf } = await import(at('pdf.js'));
    if (o.fonts) for (const f of walk(o.fonts).filter(f => /\.(shx|shp|ttf|otf|ctb)$/i.test(f))) cad.add_font(basename(f), new Uint8Array(readFileSync(f)));
    const names = o.layout.length ? o.layout : s.layouts.length ? s.layouts : ['Model'], missing = new Set(); for (const n of names) if (n !== 'Model' && !s.layouts.includes(n)) throw new Error(`Rozvržení ${n} ve výkresu není.`);
    const pages = []; for (const n of names) pages.push(() => {
      const info = JSON.parse(cad.compile(n === 'Model' ? '' : n, o.mono ? 'mono' : o.color ? 'color' : 'auto', 1)); info.missingFonts.forEach(f => missing.add(f)); if (info.missingPlotStyle) missing.add(info.missingPlotStyle);
      const page = { info, fills: cad.take_fills(), lines: cad.take_lines(), texts: cad.take_texts() }, on = new Map(s.layers.map(l => [l.name, l.on])); page.states = info.layers.map(l => on.get(l) === false ? 0 : 2);
      if (!info.sheet) { const [x, y] = info.core, w = x[1] - x[0] || 1, h = y[1] - y[0] || 1, m = .03 * Math.max(w, h); page.rect = [x[0] - m, y[0] - m, x[1] + m, y[1] + m]; page.unitsPerMm = Math.max((w + 2 * m) / 400, (h + 2 * m) / 277); }
      else if (!info.sheet.rect && info.min[0] > info.max[0]) page.rect = [0, 0, 1, 1]; return page;
    });
    const p = target(file, root, '.pdf', names.length === 1 && s.layouts.length > 1 ? ' ' + names[0].replace(/[\\/:*?"<>|]/g, '-') : ''); writeFileSync(p, await makePdf(pages, basename(file))); return { ulozeno: p, stran: names.length, nahrazenaPisma: missing.size ? [...missing] : undefined };
  },
};
if (!act[command]) fail(`Příkaz ${command} neznám.\n\n${HELP}`);
let bad = 0;
for (const [file, root] of inputs) {
  if (inputs.length > 1) console.log(`\n=== ${file}`);
  const cad = new Cad(); try { const bytes = new Uint8Array(readFileSync(file)), s = JSON.parse(cad.open(bytes.slice())); print(await act[command](cad, s, file, root, bytes)); }
  catch (e) { bad++; console.error(`CHYBA ${file}: ${e.message ?? e}`); if (e instanceof WebAssembly.RuntimeError) { console.error('Jádro spadlo, zbylé soubory pusť znovu.'); process.exit(1); } }
  try { cad.free(); } catch { }
}
if (bad) { console.error(`${bad} z ${inputs.length} souborů selhalo.`); process.exit(1); }
