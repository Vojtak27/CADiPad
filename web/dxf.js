// Poznámky jako DXF R12, který jde do BricsCADu vložit nebo připojit jako xref.
const LAYER = 'CADIPAD_POZNAMKY';
const esc = s => [...s.replace(/[\r\n]+/g, ' ')].map(c => { const n = c.codePointAt(0); return n < 127 ? c : n < 65536 ? '\\U+' + n.toString(16).toUpperCase().padStart(4, '0') : '?'; }).join('');
export const INKS = [{ css: '#e5261f', aci: 1, name: 'Červená' }, { css: '#1769ff', aci: 5, name: 'Modrá' }, { css: '#12a150', aci: 3, name: 'Zelená' }];
export function notesToDxf(items) {
  const o = [], w = (...a) => { for (let i = 0; i < a.length; i += 2) o.push(a[i], a[i + 1]); }, n = v => v.toFixed(4);
  w(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 1, 0, 'LAYER', 2, LAYER, 70, 0, 62, 1, 6, 'CONTINUOUS', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const i of items) {
    const c = INKS[i.ink]?.aci ?? 1;
    if (i.text != null) w(0, 'TEXT', 8, LAYER, 62, c, 10, n(i.at[0]), 20, n(i.at[1]), 30, '0.0', 40, n(i.h), 1, esc(i.text));
    else { w(0, 'POLYLINE', 8, LAYER, 62, c, 66, 1, 10, '0.0', 20, '0.0', 30, '0.0', 70, 0); for (const [x, y] of i.line) w(0, 'VERTEX', 8, LAYER, 10, n(x), 20, n(y), 30, '0.0'); w(0, 'SEQEND', 8, LAYER); }
  }
  w(0, 'ENDSEC', 0, 'EOF'); return o.join('\r\n') + '\r\n';
}
