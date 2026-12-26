// Vrstva nad výkresem: měření, poznámky a poloha. Souřadnice ukládá skutečné, ne posunuté.
import { INKS } from './dxf.js';
export const cz = (v, d = 2) => Number(v).toLocaleString('cs-CZ', { minimumFractionDigits: d, maximumFractionDigits: d });
export class Overlay {
  constructor(view, canvas) {
    this.view = view; this.canvas = canvas; this.g = canvas.getContext('2d'); this.points = []; this.notes = []; this.draft = null; this.place = null; this.spot = null;
    view.ondraw = () => this.draw();
  }
  get origin() { return this.view.info?.origin ?? [0, 0, 0]; }
  local(p) { const o = this.origin; return [p[0] - o[0], p[1] - o[1], (p[2] ?? o[2]) - o[2]]; }
  real(p) { const o = this.origin; return [p[0] + o[0], p[1] + o[1], p[2] + o[2]]; }
  screen(p) { return this.view.toScreen(this.local(p)); }
  /** Na listu převede papírovou délku měřítkem výřezu, ve kterém body leží. */
  scale() {
    const s = this.view.sheet; if (!s) return { k: 1 };
    const inside = v => this.points.every(p => { const l = this.local(p); return Math.abs(l[0] - v[0]) <= v[2] / 2 && Math.abs(l[1] - v[1]) <= v[3] / 2; });
    const v = s.viewports.filter(inside).sort((a, b) => a[2] * a[3] - b[2] * b[3])[0];
    return v ? { k: 1 / v[4], port: true } : { k: 1 / s.unitsPerMm, paper: true };
  }
  measure() {
    const p = this.points, { k, paper, port } = this.scale(); let total = 0, last = 0, area = 0;
    for (let i = 1; i < p.length; i++) { last = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) * k; total += last; }
    if (p.length > 2) { for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length], o = p[0]; area += (a[0] - o[0]) * (b[1] - o[1]) - (b[0] - o[0]) * (a[1] - o[1]); } area = Math.abs(area) / 2 * k * k; }
    const z = p.length > 1 && !paper && !port ? p.at(-1)[2] - p[0][2] : 0;
    return { total, last, area, z, paper, port };
  }
  addPoint(x, y) { const s = this.view.snap(x, y); this.points.push(this.real(s.p)); this.view.redraw(); return s.kind; }
  startStroke(x, y, ink) { this.draft = { ink, line: [this.real(this.view.toWorld(x, y)).slice(0, 2)] }; }
  moveStroke(x, y) { if (this.draft) { this.draft.line.push(this.real(this.view.toWorld(x, y)).slice(0, 2)); this.draw(); } }
  endStroke(keep = true) {
    const d = this.draft; this.draft = null; if (!d || !keep || d.line.length < 2) { this.draw(); return false; }
    d.line = simplify(d.line, .7 / this.view.zoom); this.notes.push(d); this.draw(); return true;
  }
  erase(x, y) {
    const near = (n, r = 18) => n.text != null
      ? (() => { const [a, b] = this.screen(n.at), h = n.h * this.view.zoom; return x > a - r && x < a + h * n.text.length * .62 + r && y < b + r && y > b - h - r; })()
      : n.line.some((p, i) => { const a = this.screen(n.line[Math.max(0, i - 1)]), b = this.screen(p), l = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, t = l ? Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / l)) : 0; return Math.hypot(a[0] + t * (b[0] - a[0]) - x, a[1] + t * (b[1] - a[1]) - y) < r; });
    const i = this.notes.findLastIndex(n => near(n)); if (i < 0) return false; this.notes.splice(i, 1); this.draw(); return true;
  }
  draw(g = this.g, clear = true) {
    const c = this.canvas, r = this.view.ratio, w = c.clientWidth, h = c.clientHeight;
    if (clear) { const W = Math.round(w * r), H = Math.round(h * r); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h); }
    if (!this.view.info) return; g.lineCap = g.lineJoin = 'round';
    for (const n of [...this.notes, ...(this.draft ? [this.draft] : [])]) {
      g.strokeStyle = g.fillStyle = INKS[n.ink]?.css ?? '#e5261f';
      if (n.text != null) { const [x, y] = this.screen(n.at), s = n.h * this.view.zoom; if (s < 3) { g.fillRect(x - 2, y - 2, 4, 4); continue; } g.font = `600 ${s / .72}px -apple-system,system-ui,sans-serif`; g.fillText(n.text, x, y); continue; }
      g.lineWidth = 3; g.beginPath(); n.line.forEach((p, i) => { const s = this.screen(p); i ? g.lineTo(...s) : g.moveTo(...s); }); g.stroke();
    }
    if (this.place) {
      const [x, y] = this.screen(this.place.p), a = this.place.accuracy * this.view.zoom;
      g.fillStyle = '#1769ff26'; g.beginPath(); g.arc(x, y, Math.max(a, 10), 0, 7); g.fill();
      g.fillStyle = '#1769ff'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill(); g.stroke();
    }
    if (this.spot) { const [x, y] = this.screen(this.spot); g.strokeStyle = '#ff8a00'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 26, 0, 7); g.stroke(); }
    if (this.points.length) {
      const s = this.points.map(p => this.screen(p)), { k, paper } = this.scale();
      const path = () => { g.beginPath(); s.forEach((p, i) => i ? g.lineTo(...p) : g.moveTo(...p)); };
      if (s.length > 2) { path(); g.closePath(); g.fillStyle = '#ff8a0022'; g.fill(); }
      path(); g.strokeStyle = '#fff'; g.lineWidth = 5; g.stroke(); g.strokeStyle = '#d96f00'; g.lineWidth = 2.5; g.stroke();
      for (const [x, y] of s) { g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 5.5, 0, 7); g.fill(); g.stroke(); }
      g.font = '600 14px -apple-system,system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      for (let i = 1; i < s.length; i++) {
        if (Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]) < 40) continue;
        const l = Math.hypot(this.points[i][0] - this.points[i - 1][0], this.points[i][1] - this.points[i - 1][1]) * k, t = cz(l, paper ? 1 : 2), x = (s[i][0] + s[i - 1][0]) / 2, y = (s[i][1] + s[i - 1][1]) / 2, tw = g.measureText(t).width + 12;
        g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x - tw / 2, y - 12, tw, 24, 6); g.fill(); g.fillStyle = '#1c2429'; g.fillText(t, x, y + 1);
      }
      g.textAlign = 'start'; g.textBaseline = 'alphabetic';
    }
  }
}
function simplify(p, tol) {
  const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1; const todo = [[0, p.length - 1]];
  while (todo.length) { const [a, b] = todo.pop(), [ax, ay] = p[a], dx = p[b][0] - ax, dy = p[b][1] - ay, l = Math.hypot(dx, dy); let far = tol, at = -1;
    for (let i = a + 1; i < b; i++) { const d = l > 1e-9 ? Math.abs((p[i][0] - ax) * dy - (p[i][1] - ay) * dx) / l : Math.hypot(p[i][0] - ax, p[i][1] - ay); if (d > far) { far = d; at = i; } }
    if (at > 0) { keep[at] = 1; todo.push([a, at], [at, b]); } }
  return p.filter((_, i) => keep[i]);
}
