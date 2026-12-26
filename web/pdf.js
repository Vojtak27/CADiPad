// Vektorové PDF z připravené geometrie. Stejný soubor používá aplikace i příkazový řádek.
const MM = 72 / 25.4, n2 = v => { const t = v.toFixed(2); return t.endsWith('.00') ? t.slice(0, -3) : t; };
const rgb = c => c.map(v => (v / 255).toFixed(3).replace(/\.?0+$/, '')).join(' ');
/** page: { info, fills, lines, texts, states?, rect?, unitsPerMm?, notes?, marks? } */
function content(page) {
  const sheet = page.info.sheet, rect = page.rect ?? sheet?.rect ?? [page.info.min[0], page.info.min[1], page.info.max[0], page.info.max[1]], u = page.unitsPerMm ?? sheet?.unitsPerMm ?? 1;
  const k = MM / u, w = (rect[2] - rect[0]) * k, h = (rect[3] - rect[1]) * k, X = x => n2((x - rect[0]) * k), Y = y => n2((y - rect[1]) * k);
  const out = [], alphas = new Set(), jobs = [], states = page.states;
  const outside = (x0, y0, x1, y1) => Math.max(x0, x1) < rect[0] || Math.min(x0, x1) > rect[2] || Math.max(y0, y1) < rect[1] || Math.min(y0, y1) > rect[3];
  const paint = (r, g, b, flags, layer) => {
    let c = flags & 4 ? [255, 255, 255] : flags & 1 ? [0, 0, 0] : [r, g, b];
    if (!sheet && !(flags & 6) && c[0] * .3 + c[1] * .59 + c[2] * .11 > 191) c = c.map(v => v * .72);
    if (states && states[layer] === 1) c = c.map(v => 255 - (255 - v) * .22);
    return c;
  };
  const triangles = (buf, kind) => {
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2), i32 = new Uint32Array(buf.buffer, buf.byteOffset, buf.length >> 2);
    for (let t = 0, n = buf.length / 96; t < n; t++) {
      const o = t * 24, b = o * 4, layer = i32[o + 6]; if (states && !states[layer]) continue;
      jobs.push({ z: i32[o + 7] * 4 + kind, s: jobs.length, f, o, key: i32[o + 3] + ':' + (buf[b + 19] & 5) + ':' + i32[o + 5], c: paint(buf[b + 12], buf[b + 13], buf[b + 14], buf[b + 19], layer), a: buf[b + 15] });
    }
  };
  if (page.fills.length) triangles(page.fills, 0); if (page.texts.length) triangles(page.texts, 2);
  { const buf = page.lines, f = new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2), i32 = new Uint32Array(buf.buffer, buf.byteOffset, buf.length >> 2);
    for (let t = 0, n = buf.length / 44; t < n; t++) {
      const o = t * 11, b = o * 4, layer = i32[o + 9]; if (states && !states[layer] || outside(f[o], f[o + 1], f[o + 3], f[o + 4])) continue;
      const mm = Math.max(buf[b + 28] / 50, sheet ? .05 : .09); jobs.push({ z: i32[o + 10] * 4 + 1, s: jobs.length, line: f, o, mm, free: [buf[b + 29], buf[b + 30]], c: paint(buf[b + 24], buf[b + 25], buf[b + 26], buf[b + 31], layer), a: buf[b + 27] });
    } }
  jobs.sort((a, b) => a.z - b.z || a.s - b.s);
  let fill = '', stroke = '', width = '', cap = '', alpha = '255';
  const setAlpha = a => { a = String(a); if (a !== alpha) { alphas.add(a); out.push(`/A${a} gs`); alpha = a; } };
  for (let i = 0; i < jobs.length;) {
    const j = jobs[i]; setAlpha(j.a);
    if (j.line) {
      const c = rgb(j.c), wd = n2(j.mm * MM); if (c !== stroke) { out.push(c + ' RG'); stroke = c; } if (wd !== width) { out.push(wd + ' w'); width = wd; }
      const f = j.line, cp = j.free[0] || j.free[1] ? '0' : '1'; if (cp !== cap) { out.push(cp + ' J'); cap = cp; }
      let s = `${X(f[j.o])} ${Y(f[j.o + 1])} m ${X(f[j.o + 3])} ${Y(f[j.o + 4])} l`, last = j, e = i + 1;
      while (e < jobs.length && jobs[e].line === f && jobs[e].mm === j.mm && jobs[e].a === j.a && jobs[e].z === j.z && e - i < 4000) {
        const q = jobs[e]; if (f[q.o] !== f[last.o + 3] || f[q.o + 1] !== f[last.o + 4] || q.c.some((v, k) => v !== j.c[k])) break;
        s += ` ${X(f[q.o + 3])} ${Y(f[q.o + 4])} l`; last = q; e++;
      }
      out.push(s + ' S'); i = e; continue;
    }
    // Trojúhelníky jednoho prvku se složí zpět na obrys, jinak by mezi nimi prosvítaly spáry.
    const c = rgb(j.c); if (c !== fill) { out.push(c + ' rg'); fill = c; }
    const edges = new Map(); let e = i, box = [1e9, 1e9, -1e9, -1e9];
    while (e < jobs.length && !jobs[e].line && jobs[e].f === j.f && jobs[e].z === j.z && jobs[e].key === j.key) {
      const { f, o } = jobs[e], p = [0, 8, 16].map(q => [f[o + q], f[o + q + 1]]); e++;
      const area = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]); if (!area) continue; if (area < 0) p.reverse();
      for (const [x, y] of p) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
      for (let q = 0; q < 3; q++) { const a = p[q].join(), b = p[(q + 1) % 3].join(), back = b + '|' + a, fwd = a + '|' + b; if (edges.has(back)) { const m = edges.get(back); m > 1 ? edges.set(back, m - 1) : edges.delete(back); } else edges.set(fwd, (edges.get(fwd) ?? 0) + 1); }
    }
    i = e; if (outside(...box) || !edges.size) continue;
    const next = new Map(); for (const [k, m] of edges) { const [a, b] = k.split('|'); if (!next.has(a)) next.set(a, []); for (let q = 0; q < m; q++) next.get(a).push(b); }
    const P = p => { const q = p.indexOf(','); return X(+p.slice(0, q)) + ' ' + Y(+p.slice(q + 1)); }; let s = '';
    for (const start of next.keys()) while (next.get(start).length) { let p = next.get(start).pop(); s += P(start) + ' m '; while (p !== start) { s += P(p) + ' l '; const q = next.get(p)?.pop(); if (!q) break; p = q; } s += 'h '; }
    out.push(s + 'f');
  }
  setAlpha(255);
  for (const n of page.notes ?? []) {
    if (n.line) out.push(`${rgb(n.color)} RG ${n2(n.mm * MM)} w 1 J 1 j ` + n.line.map((p, i) => `${X(p[0])} ${Y(p[1])} ${i ? 'l' : 'm'}`).join(' ') + ' S');
    else { let s = rgb(n.color) + ' rg '; for (let i = 0; i + 5 < n.triangles.length; i += 6) s += `${X(n.triangles[i])} ${Y(n.triangles[i + 1])} m ${X(n.triangles[i + 2])} ${Y(n.triangles[i + 3])} l ${X(n.triangles[i + 4])} ${Y(n.triangles[i + 5])} l h `; out.push(s + 'f'); }
  }
  return { w, h, body: '1 j 0 J\n' + out.join('\n'), alphas };
}
async function deflate(bytes) { const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')); return new Uint8Array(await new Response(s).arrayBuffer()); }
const text = s => '<FEFF' + [...Array(s.length)].map((_, i) => s.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase() + '>';
export async function makePdf(pages, title = '') {
  const enc = new TextEncoder(), parts = [], at = []; let size = 0; const put = b => { const x = typeof b === 'string' ? enc.encode(b) : b; parts.push(x); size += x.length; };
  const obj = (n, ...b) => { at[n] = size; put(`${n} 0 obj\n`); b.forEach(put); put('\nendobj\n'); };
  put('%PDF-1.7\n'); put(new Uint8Array([37, 200, 201, 202, 10])); const kids = pages.map((_, i) => 4 + i * 2);
  obj(1, '<</Type/Catalog/Pages 2 0 R>>'); obj(2, `<</Type/Pages/Count ${pages.length}/Kids[${kids.map(k => k + ' 0 R').join(' ')}]>>`);
  obj(3, `<</Producer${text('CADiPad')}/Title${text(title)}>>`);
  for (let i = 0; i < pages.length; i++) {
    const c = content(typeof pages[i] === 'function' ? await pages[i]() : pages[i]), data = await deflate(enc.encode(c.body)); c.body = '';
    const gs = [...c.alphas].map(a => `/A${a}<</ca ${(a / 255).toFixed(3)}/CA ${(a / 255).toFixed(3)}>>`).join('');
    obj(kids[i], `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${n2(c.w)} ${n2(c.h)}]/Resources<</ExtGState<<${gs}>>>>/Contents ${kids[i] + 1} 0 R>>`);
    obj(kids[i] + 1, `<</Length ${data.length}/Filter/FlateDecode>>stream\n`, data, '\nendstream');
  }
  const x = size, n = at.length; put(`xref\n0 ${n}\n0000000000 65535 f \n` + at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<</Size ${n}/Root 1 0 R/Info 3 0 R>>\nstartxref\n${x}\n%%EOF\n`);
  const all = new Uint8Array(size); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } return all;
}
