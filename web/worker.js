// Výpočty běží mimo hlavní vlákno. Jediné síťové čtení je načtení vlastního jádra aplikace.
import init, { Cad } from './pkg/cadipad_core.js';
const ready = init().then(() => new Cad());
const compile = (cad, { layout, plot, lts }) => {
  const info = JSON.parse(cad.compile(layout, plot, lts));
  const buffers = [cad.take_fills(), cad.take_lines(), cad.take_texts()];
  return [{ info, fills: buffers[0], lines: buffers[1], texts: buffers[2] }, buffers.map(b => b.buffer)];
};
const status = cad => { const [undo, redo] = cad.history(); return { undo: !!undo, redo: !!redo, summary: JSON.parse(cad.overview()) }; };
const actions = {
  fonts(cad, { fonts }) { cad.clear_fonts(); for (const f of fonts) cad.add_font(f.name, new Uint8Array(f.data)); return [true]; },
  open(cad, { data }) { return [JSON.parse(cad.open(new Uint8Array(data)))]; },
  xref(cad, { files }) { for (const f of files) cad.add_xref(f.name, new Uint8Array(f.data)); return [true]; },
  compile(cad, options) { return compile(cad, options); },
  texts(cad) { return [JSON.parse(cad.texts())]; },
  bim(cad) { return [JSON.parse(cad.bim_table())]; },
  edit(cad, { command }) { const result = JSON.parse(cad.edit(JSON.stringify(command))); return [{ ...result, ...status(cad) }]; },
  step(cad, { back }) { back ? cad.undo() : cad.redo(); return [status(cad)]; },
  ids(cad, { handles }) { return [[...cad.ids_of(handles.join(','))]]; },
  handles(cad, { ids }) { return [ids.map(id => JSON.parse(cad.info(id))?.handle).filter(Boolean)]; },
  save(cad) { const b = cad.save(); return [b, [b.buffer]]; },
  call(cad, { method, args }) { return [cad[method](...args)]; },
  info(cad, { id }) { return [JSON.parse(cad.info(id))]; },
};
let queue = Promise.resolve();
onmessage = ({ data }) => {
  queue = queue.then(async () => {
    try {
      const [result, transfer = []] = actions[data.type](await ready, data);
      postMessage({ n: data.n, result }, transfer);
    } catch (e) { postMessage({ n: data.n, error: String(e?.message ?? e), fatal: e instanceof WebAssembly.RuntimeError }); }
  });
};
