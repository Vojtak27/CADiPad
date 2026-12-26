// Kreslení ve WebGL2. Trojúhelníky: 32 bajtů na vrchol. Úsečky: 44 bajtů na kus.
const COMMON = `#version 300 es
precision highp float; precision highp int;
uniform vec3 target; uniform mat3 turn; uniform vec2 scale; uniform float depth, bias, picking, flatOrder, orders, sheetPx;
uniform vec3 paper, ink;
uniform highp sampler2D layers, marks;
flat out vec4 vColor; 
float layerState(uint i){ return texelFetch(layers, ivec2(int(i)%1024, int(i)/1024), 0).r; }
// Ve 2D rozhoduje pořadí kreslení z výkresu, díky tomu fungují i podložené texty a masky.
vec4 place(vec3 p, uint order, float kind){ vec3 v = turn*(p-target); float z = flatOrder>.5 ? .98-1.9*(float(order)*4.+kind)/(orders*4.+4.) : -v.z*depth-bias; return vec4(v.xy*scale, z, 1.); }
vec4 idColor(uint id, float kind){ uint n=id+1u; return vec4(float(n&255u),float((n>>8)&255u),float((n>>16)&255u),kind)/255.; }
vec4 shade(vec4 c, float flags, uint id, float state){
  int f=int(flags+.5);
  if((f&1)==1) c.rgb=ink;
  if((f&4)==4) c.rgb=paper;
  vec4 m=texelFetch(marks, ivec2(int(id)%1024, int(id)/1024), 0);
  if(m.a>.1) return vec4(m.rgb,1.);
  // Tmavě modrá na tmavém a žlutá na bílém pozadí by nešly přečíst.
  if((f&6)==0 && sheetPx<=0.){ float l=dot(c.rgb,vec3(.3,.59,.11)); if(paper.r<.5 && l<.25) c.rgb=mix(c.rgb,vec3(1.),.42*(1.-l*4.)); else if(paper.r>.5 && l>.75 && (f&4)==0) c.rgb*=.72; }
  if(state<.9) c.rgb=mix(paper,c.rgb,.22);
  return c;
}`;
const TRI = COMMON + `
layout(location=0) in vec3 pos; layout(location=1) in vec4 color; layout(location=2) in vec4 normal; layout(location=3) in uint id; layout(location=4) in uint layer; layout(location=5) in uint order; uniform float kind;
void main(){
  float s=layerState(layer);
  if(s<.1){ gl_Position=vec4(2.,2.,2.,1.); return; }
  gl_Position=place(pos,order,kind);
  if(picking>.5){ vColor=idColor(id,255.); return; }
  // Příznaky jsou v posledním bajtu; normály přicházejí jako -1 až 1.
  float flags=normal.w*127.;
  vec4 c=shade(color,flags,id,s);
  if((int(flags+.5)&2)==2){ vec3 n=normalize(turn*normal.xyz); c.rgb*=.42+.58*abs(dot(n,normalize(vec3(.35,.5,.8)))); }
  vColor=c;
}`;
const LINE = COMMON + `
uniform vec2 size; uniform float unit;
layout(location=0) in vec3 a; layout(location=1) in vec3 b; layout(location=2) in vec4 color; layout(location=3) in vec4 style; layout(location=4) in uint id; layout(location=5) in uint layer; layout(location=6) in uint order;
void main(){
  float s=layerState(layer);
  if(s<.1){ gl_Position=vec4(2.,2.,2.,1.); return; }
  vec4 p=place(a,order,1.), q=place(b,order,1.);
  vec2 d=(q.xy-p.xy)*size; float l=length(d); d=l>1e-6?d/l:vec2(1.,0.);
  float mm=style.x*255./50.;
  float w=sheetPx>0.?max(mm*sheetPx,.9*unit):unit*(mm>.26?min(1.+mm*2.2,6.):1.15);
  float m=texelFetch(marks, ivec2(int(id)%1024, int(id)/1024), 0).a; if(m>.9) w+=2.*unit;
  vec2 corner=vec2(float(gl_VertexID&1), float(gl_VertexID>>1)*2.-1.);
  gl_Position=mix(p,q,corner.x);
  gl_Position.xy+=(vec2(-d.y,d.x)*corner.y+d*(corner.x*2.-1.)*.5*(1.-(corner.x<.5?style.y:style.z)))*w/size;
  vColor=picking>.5?idColor(id,128.):shade(color,style.w*255.,id,s);
}`;
const FRAG = `#version 300 es
precision mediump float; flat in vec4 vColor; uniform float opaque; out vec4 o;
void main(){ o=vColor; if(opaque>.5) return; }`;

const PAPER = `#version 300 es
precision highp float; uniform vec3 target; uniform mat3 turn; uniform vec2 scale; uniform vec4 rect; uniform vec3 paper; flat out vec4 vColor;
void main(){ vec2 c=vec2(float(gl_VertexID&1),float(gl_VertexID>>1)); vec3 v=turn*(vec3(mix(rect.xy,rect.zw,c),target.z)-target); gl_Position=vec4(v.xy*scale,.995,1.); vColor=vec4(paper,1.); }`;
const DARK = [.106, .125, .141], DESK = [.55, .59, .61];
export const SELECTED = [255, 138, 0], MISSING = [255, 51, 115];

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Prohlížeč nepodporuje WebGL2.');
    this.tri = this.program(TRI); this.line = this.program(LINE); this.paperP = this.program(PAPER); this.empty = gl.createVertexArray();
    this.sets = {};
    this.target = [0, 0, 0]; this.zoom = 1; this.yaw = 0; this.pitch = 0; this.light = false;
    this.radius = 1; this.solid = false;
    this.layerTex = this.texture(); this.markTex = this.texture();
    this.setLayers([]); this.setMarks(1, new Map());
    this.pickFbo();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.onlost?.(); });
  }
  program(vs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, FRAG]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(sh));
      gl.attachShader(p, sh);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader: ' + gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    return { p, u };
  }
  texture() {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }
  fill(tex, d, h, rgba) {
    const gl = this.gl; gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, rgba ? gl.RGBA8 : gl.R8, 1024, h, 0, rgba ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, d);
    this.redraw();
  }
  /** 0 skrytá, 1 ztlumená, 2 plná */
  setLayers(states) { this.states = states; const h = Math.max(1, Math.ceil(states.length / 1024)), d = new Uint8Array(1024 * h); states.forEach((s, i) => d[i] = s * 127); this.fill(this.layerTex, d, h, false); }
  /** colors: Map číslo prvku -> [r, g, b] */
  setMarks(count, colors, selected = -1) {
    const h = Math.max(1, Math.ceil(count / 1024)), d = new Uint8Array(4096 * h);
    for (const [i, c] of colors) d.set([...c, 128], i * 4);
    if (selected >= 0) d.set([...SELECTED, 255], selected * 4);
    this.fill(this.markTex, d, h, true);
  }
  load({ info, fills, lines, texts }) {
    const gl = this.gl;
    for (const s of Object.values(this.sets)) { gl.deleteBuffer(s.buf); gl.deleteVertexArray(s.vao); }
    this.info = info; this.sheet = info.sheet; this.data = { fills, lines, texts };
    const make = (data, stride, attrs) => {
      const vao = gl.createVertexArray(), buf = gl.createBuffer();
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      attrs.forEach(([n, type, norm, off], i) => {
        gl.enableVertexAttribArray(i);
        if (type === gl.UNSIGNED_INT) gl.vertexAttribIPointer(i, n, type, stride, off); else gl.vertexAttribPointer(i, n, type, norm, stride, off);
        if (stride === 44) gl.vertexAttribDivisor(i, 1);
      });
      gl.bindVertexArray(null);
      return { vao, buf, n: data.length / stride };
    };
    const F = gl.FLOAT, U = gl.UNSIGNED_BYTE, B = gl.BYTE, I = gl.UNSIGNED_INT;
    const t = [[3, F, false, 0], [4, U, true, 12], [4, B, true, 16], [1, I, false, 20], [1, I, false, 24], [1, I, false, 28]];
    this.sets = { fills: make(fills, 32, t), texts: make(texts, 32, t), lines: make(lines, 44, [[3, F, false, 0], [3, F, false, 12], [4, U, true, 24], [4, U, true, 28], [1, I, false, 32], [1, I, false, 36], [1, I, false, 40]]) };
    this.solid = false;
    for (let i = 19; i < fills.length; i += 32) if (fills[i] & 2) { this.solid = true; break; }
    const has = info.min[0] <= info.max[0];
    this.radius = has ? Math.hypot(...[0, 1, 2].map(i => info.max[i] - info.min[i])) || 1 : 1;
    this.fit();
  }
  resize() {
    const c = this.canvas, r = Math.min(devicePixelRatio || 1, 2), w = Math.max(1, Math.round(c.clientWidth * r)), h = Math.max(1, Math.round(c.clientHeight * r));
    this.ratio = r; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } this.redraw();
  }
  turn() { // řádky: vpravo, nahoru, k oku
    const [cy, sy, cp, sp] = [Math.cos(this.yaw), Math.sin(this.yaw), Math.cos(this.pitch), Math.sin(this.pitch)];
    return [[cy, sy, 0], [-sy * cp, cy * cp, sp], [sy * sp, -cy * sp, cp]];
  }
  redraw() { if (!this.pending) { this.pending = true; requestAnimationFrame(() => { this.pending = false; this.draw(); }); } }
  uniforms({ u, p }, w, h, shift, picking) {
    const gl = this.gl, m = this.turn(); gl.useProgram(p);
    const t = this.target, tx = [0, 1, 2].map(i => t[i] + m[0][i] * shift[0] + m[1][i] * shift[1]);
    gl.uniform3fv(u.target, tx); gl.uniformMatrix3fv(u.turn, false, [0, 1, 2].flatMap(c => [m[0][c], m[1][c], m[2][c]]));
    const z = this.zoom * this.ratio; gl.uniform2f(u.scale, 2 * z / w, 2 * z / h);
    // Hloubka jen kolem toho, co je vidět, jinak by na dlouhé stavbě chyběla přesnost.
    gl.uniform1f(u.depth, .9 / (this.radius * 1.5)); gl.uniform1f(u.picking, picking ? 1 : 0);
    gl.uniform3fv(u.paper, this.sheet || this.light ? [1, 1, 1] : DARK); if (u.ink) gl.uniform3fv(u.ink, this.sheet ? [0, 0, 0] : this.light ? [.07, .08, .09] : [1, 1, 1]);
    gl.uniform1f(u.flatOrder, this.solid ? 0 : 1); gl.uniform1f(u.orders, this.info?.orders ?? 1);
    gl.uniform1f(u.sheetPx, this.sheet && !picking ? this.sheet.unitsPerMm * z : 0);
    gl.uniform1i(u.layers, 0); gl.uniform1i(u.marks, 1); gl.uniform1f(u.opaque, 1);
    if (u.size) { gl.uniform2f(u.size, w, h); gl.uniform1f(u.unit, this.ratio * (picking ? 1.5 : 1)); }
  }
  pass(w, h, shift, picking) {
    const gl = this.gl, s = this.sets; if (!s.fills) return;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.layerTex); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.markTex); gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (this.sheet?.rect && !picking) {
      const { p, u } = this.paperP, m = this.turn(), z = this.zoom * this.ratio; gl.useProgram(p); gl.bindVertexArray(this.empty);
      gl.uniform3fv(u.target, this.target); gl.uniformMatrix3fv(u.turn, false, [0, 1, 2].flatMap(c => [m[0][c], m[1][c], m[2][c]])); gl.uniform2f(u.scale, 2 * z / w, 2 * z / h);
      const r = this.sheet.rect, d = 4 / this.zoom; gl.disable(gl.BLEND);
      gl.uniform4f(u.rect, r[0] + d, r[1] - d, r[2] + d, r[3] - d); gl.uniform3f(u.paper, .4, .43, .45); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.uniform4f(u.rect, ...r); gl.uniform3f(u.paper, 1, 1, 1); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (picking) gl.disable(gl.BLEND); else { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
    this.uniforms(this.tri, w, h, shift, picking); gl.uniform1f(this.tri.u.bias, 0); gl.uniform1f(this.tri.u.kind, 0);
    if (this.solid) gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 2);
    gl.bindVertexArray(s.fills.vao); gl.drawArrays(gl.TRIANGLES, 0, s.fills.n);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    this.uniforms(this.line, w, h, shift, picking); gl.uniform1f(this.line.u.bias, 2e-6);
    gl.bindVertexArray(s.lines.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.lines.n);
    this.uniforms(this.tri, w, h, shift, picking); gl.uniform1f(this.tri.u.bias, 4e-6); gl.uniform1f(this.tri.u.kind, 2);
    gl.bindVertexArray(s.texts.vao); gl.drawArrays(gl.TRIANGLES, 0, s.texts.n);
    gl.bindVertexArray(null);
  }
  draw() {
    const gl = this.gl, c = this.canvas; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(...(this.sheet ? this.sheet.rect ? DESK : [1, 1, 1] : this.light ? [1, 1, 1] : DARK), 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.pass(c.width, c.height, [0, 0], false);
    this.ondraw?.();
  }
  pickFbo() {
    const gl = this.gl, n = this.pickSize = 49; this.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    for (const [f, a] of [[gl.RGBA8, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) {
      const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorage(gl.RENDERBUFFER, f, n, n); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, a, gl.RENDERBUFFER, r);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  /** Prvek nejblíž doteku; čára poblíž má přednost před plochou pod prstem. */
  pick(x, y) {
    const gl = this.gl, n = this.pickSize, c = this.canvas;
    const shift = [(x - c.clientWidth / 2) / this.zoom, (c.clientHeight / 2 - y) / this.zoom];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.viewport(0, 0, n, n); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.pass(n, n, shift, true);
    const px = new Uint8Array(n * n * 4); gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    let best = -1, score = Infinity; const mid = (n - 1) / 2, reach = 12 * this.ratio;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const o = (j * n + i) * 4; if (!px[o + 3]) continue;
      const d = Math.hypot(i - mid, j - mid); if (d > reach) continue;
      const s = d + (px[o + 3] > 200 ? 6 * this.ratio : 0);
      if (s < score) { score = s; best = px[o] + (px[o + 1] << 8) + (px[o + 2] << 16) - 1; }
    }
    this.redraw(); return best;
  }
  /** Bod výkresu (bez bázového posunu) na obrazovku a zpět v půdorysu. */
  toScreen(p) { const m = this.turn(), d = p.map((v, i) => v - this.target[i]), k = r => r[0] * d[0] + r[1] * d[1] + r[2] * d[2]; return [this.canvas.clientWidth / 2 + k(m[0]) * this.zoom, this.canvas.clientHeight / 2 - k(m[1]) * this.zoom]; }
  toWorld(x, y) { return [this.target[0] + (x - this.canvas.clientWidth / 2) / this.zoom, this.target[1] + (this.canvas.clientHeight / 2 - y) / this.zoom, 0]; }
  /** Uchopení: konec úsečky, jinak nejbližší bod na čáře. Jen v půdorysu. */
  snap(x, y, reach = 22) {
    const w = this.toWorld(x, y), r = reach / this.zoom, d = this.data?.lines; let end = null, ed = r, near = null, nd = r; const close = [];
    if (d) {
      const f = new Float32Array(d.buffer, d.byteOffset, d.length >> 2), u = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2), [X, Y] = w;
      for (let i = 0; i < f.length; i += 11) {
        const ax = f[i], ay = f[i + 1], bx = f[i + 3], by = f[i + 4];
        if (ax < X - r && bx < X - r || ax > X + r && bx > X + r || ay < Y - r && by < Y - r || ay > Y + r && by > Y + r) continue;
        if (this.states[u[i + 9]] !== 2) continue;
        const da = Math.hypot(ax - X, ay - Y), db = Math.hypot(bx - X, by - Y);
        if (!this.known?.has(u[i + 8])) { if (da < ed) { ed = da; end = [ax, ay, f[i + 2]]; } if (db < ed) { ed = db; end = [bx, by, f[i + 5]]; } }
        const l = (bx - ax) ** 2 + (by - ay) ** 2, t = l ? Math.max(0, Math.min(1, ((X - ax) * (bx - ax) + (Y - ay) * (by - ay)) / l)) : 0;
        const p = [ax + t * (bx - ax), ay + t * (by - ay), f[i + 2] + t * (f[i + 5] - f[i + 2])], dn = Math.hypot(p[0] - X, p[1] - Y);
        if (dn < r && close.length < 40) close.push(f.subarray(i, i + 6)); if (dn < nd) { nd = dn; near = p; }
      }
    }
    // Průsečíky, středy a vložení mají přednost před obyčejným místem na čáře.
    let best = end ? { p: end, kind: 'end', d: ed } : null; const try_ = (p, kind, handicap) => { const l = Math.hypot(p[0] - w[0], p[1] - w[1]) + handicap * r; if (l < r && (!best || l < best.d)) best = { p, kind, d: l }; };
    for (let i = 0; i < close.length; i++) for (let j = i + 1; j < close.length; j++) { const a = close[i], b = close[j], dx = a[3] - a[0], dy = a[4] - a[1], ex = b[3] - b[0], ey = b[4] - b[1], c = dx * ey - dy * ex; if (Math.abs(c) < 1e-9 * Math.hypot(dx, dy) * Math.hypot(ex, ey)) continue; const t = ((b[0] - a[0]) * ey - (b[1] - a[1]) * ex) / c, u = ((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) / c; if (t >= 0 && t <= 1 && u >= 0 && u <= 1) try_([a[0] + t * dx, a[1] + t * dy, a[2] + t * (a[5] - a[2])], 'cross', .1); }
    const s = this.snaps; if (s) for (let i = 0; i < s.length; i += 5) if (Math.abs(s[i] - w[0]) < r && Math.abs(s[i + 1] - w[1]) < r && this.states[s[i + 4]] === 2) try_([s[i], s[i + 1], s[i + 2]], ['', 'mid', 'center', 'insert', 'end'][s[i + 3]], s[i + 3] === 4 ? 0 : .2);
    return best ?? (near ? { p: near, kind: 'line' } : { p: w, kind: 'free' });
  }
  /** Prvky v okně; `crossing` bere i ty, které okno jen protíná. */
  within([ax, ay, bx, by], crossing) {
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by), hit = new Set(), out = new Set();
    const cuts = (x, y, X, Y) => { let a = 0, b = 1; const dx = X - x, dy = Y - y; for (const [p, q] of [[-dx, x - x0], [dx, x1 - x], [-dy, y - y0], [dy, y1 - y]]) { if (!p) { if (q < 0) return false; } else { const t = q / p; if (p < 0) a = Math.max(a, t); else b = Math.min(b, t); } } return a <= b; };
    const scan = (d, stride, points, at) => { if (!d) return; const f = new Float32Array(d.buffer, d.byteOffset, d.length >> 2), u = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2); for (let i = 0; i < f.length; i += stride) { if (this.states[u[i + at + 1]] !== 2) continue; const id = u[i + at]; for (let p = 0; p < points; p++) { const x = f[i + p * 3], y = f[i + p * 3 + 1]; if (x < x0 || x > x1 || y < y0 || y > y1) out.add(id); else hit.add(id); } if (points === 2 && !hit.has(id) && cuts(f[i], f[i + 1], f[i + 3], f[i + 4])) hit.add(id); } };
    if (this.data) { scan(this.data.fills, 8, 1, 5); scan(this.data.texts, 8, 1, 5); scan(this.data.lines, 11, 2, 8); }
    return [...hit].filter(id => crossing || !out.has(id));
  }
  pan(dx, dy) { const m = this.turn(); for (let i = 0; i < 3; i++) this.target[i] -= (m[0][i] * dx - m[1][i] * dy) / this.zoom; this.redraw(); }
  zoomAt(x, y, k) {
    const px = x - this.canvas.clientWidth / 2, py = y - this.canvas.clientHeight / 2, z = this.zoom;
    this.zoom = Math.min(1e5, Math.max(z * k, 1e-5)); const r = this.zoom / z; this.pan(px * (1 - r), py * (1 - r)); 
  }
  orbit(dx, dy) { this.yaw -= dx * .008; this.pitch = Math.max(0, Math.min(Math.PI, this.pitch - dy * .008)); this.redraw(); }
  /** Rozsah vrcholů, které projdou podmínkou (číslo prvku, číslo hladiny). */
  bounds(test) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const scan = (data, stride, points, at) => {
      if (!data) return; const f = new Float32Array(data.buffer, data.byteOffset, data.length >> 2), u = new Uint32Array(data.buffer, data.byteOffset, data.length >> 2), s = stride / 4;
      for (let i = 0; i < f.length; i += s) { if (!test(u[i + at], u[i + at + 1])) continue; for (let p = 0; p < points; p++) for (let k = 0; k < 3; k++) { const v = f[i + p * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    };
    if (this.data) { scan(this.data.fills, 32, 1, 5); scan(this.data.texts, 32, 1, 5); scan(this.data.lines, 44, 2, 8); }
    return lo[0] <= hi[0] ? [lo, hi] : null;
  }
  fit(box) {
    if (!box && this.sheet?.rect) { const r = this.sheet.rect; box = [[r[0], r[1], 0], [r[2], r[3], 0]]; }
    if (!box && this.info) {
      const { min, max, core } = this.info; if (min[0] > max[0]) return;
      // Osamělý prvek kilometry daleko nesmí zmenšit celý výkres na tečku.
      const pad = i => Math.max((core[i][1] - core[i][0]) * .25, 1);
      box = [[0, 1, 2].map(i => Math.max(min[i], core[i][0] - pad(i))), [0, 1, 2].map(i => Math.min(max[i], core[i][1] + pad(i)))];
    }
    if (!box) return;
    const [lo, hi] = box, m = this.turn(); this.target = lo.map((v, i) => (v + hi[i]) / 2);
    const span = r => Math.abs(r[0]) * (hi[0] - lo[0]) + Math.abs(r[1]) * (hi[1] - lo[1]) + Math.abs(r[2]) * (hi[2] - lo[2]);
    const w = Math.max(span(m[0]), 1e-3), h = Math.max(span(m[1]), 1e-3);
    this.zoom = Math.min(this.canvas.clientWidth / w, this.canvas.clientHeight / h) * .92; this.redraw();
  }
  /** Přepnutí do 3D: otáčet kolem toho, co je právě uprostřed. */
  set3d(on) {
    if (on) {
      const hw = this.canvas.clientWidth / 2 / this.zoom, hh = this.canvas.clientHeight / 2 / this.zoom, z = [];
      for (const [d, stride] of [[this.data?.fills, 8], [this.data?.lines, 11]]) {
        if (!d) continue; const f = new Float32Array(d.buffer, d.byteOffset, d.length >> 2), step = stride * Math.max(1, Math.floor(f.length / stride / 200000));
        for (let i = 0; i < f.length; i += step) if (Math.abs(f[i] - this.target[0]) < hw && Math.abs(f[i + 1] - this.target[1]) < hh) z.push(f[i + 2]);
      }
      if (z.length) { z.sort((a, b) => a - b); this.target[2] = z[z.length >> 1]; }
      this.yaw = -.6; this.pitch = 1;
    } else { this.yaw = 0; this.pitch = 0; }
    this.redraw();
  }
}
