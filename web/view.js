// Kreslení ve WebGL2. Trojúhelníky: 28 bajtů na vrchol. Úsečky: 40 bajtů na kus.
const COMMON = `#version 300 es
precision highp float; precision highp int;
uniform vec3 target; uniform mat3 turn; uniform vec2 scale; uniform float depth, bias, picking;
uniform vec3 paper, ink;
uniform highp sampler2D layers, marks;
flat out vec4 vColor; 
float layerState(uint i){ return texelFetch(layers, ivec2(int(i)%1024, int(i)/1024), 0).r; }
vec4 place(vec3 p){ vec3 v = turn*(p-target); return vec4(v.xy*scale, -v.z*depth-bias, 1.); }
vec4 idColor(uint id, float kind){ uint n=id+1u; return vec4(float(n&255u),float((n>>8)&255u),float((n>>16)&255u),kind)/255.; }
vec4 shade(vec4 c, float flags, uint id, float state){
  int f=int(flags+.5);
  if((f&1)==1) c.rgb=ink;
  if((f&4)==4) c.rgb=paper;
  float m=texelFetch(marks, ivec2(int(id)%1024, int(id)/1024), 0).r;
  if(m>.1) return vec4(m>.7?vec3(1.,.54,0.):vec3(1.,.2,.45), 1.);
  // Tmavě modrá na tmavém a žlutá na bílém pozadí by nešly přečíst.
  if((f&2)==0){ float l=dot(c.rgb,vec3(.3,.59,.11)); if(paper.r<.5 && l<.25) c.rgb=mix(c.rgb,vec3(1.),.42*(1.-l*4.)); else if(paper.r>.5 && l>.75 && (f&4)==0) c.rgb*=.72; }
  if(state<.9) c.rgb=mix(paper,c.rgb,.22);
  return c;
}`;
const TRI = COMMON + `
layout(location=0) in vec3 pos; layout(location=1) in vec4 color; layout(location=2) in vec4 normal; layout(location=3) in uint id; layout(location=4) in uint layer;
void main(){
  float s=layerState(layer);
  if(s<.1){ gl_Position=vec4(2.,2.,2.,1.); return; }
  gl_Position=place(pos);
  if(picking>.5){ vColor=idColor(id,255.); return; }
  // Příznaky jsou v posledním bajtu; normály přicházejí jako -1 až 1.
  float flags=normal.w*127.;
  vec4 c=shade(color,flags,id,s);
  if((int(flags+.5)&2)==2){ vec3 n=normalize(turn*normal.xyz); c.rgb*=.42+.58*abs(dot(n,normalize(vec3(.35,.5,.8)))); }
  vColor=c;
}`;
const LINE = COMMON + `
uniform vec2 size; uniform float unit;
layout(location=0) in vec3 a; layout(location=1) in vec3 b; layout(location=2) in vec4 color; layout(location=3) in vec4 style; layout(location=4) in uint id; layout(location=5) in uint layer;
void main(){
  float s=layerState(layer);
  if(s<.1){ gl_Position=vec4(2.,2.,2.,1.); return; }
  vec4 p=place(a), q=place(b);
  vec2 d=(q.xy-p.xy)*size; float l=length(d); d=l>1e-6?d/l:vec2(1.,0.);
  float mm=style.x*255./50.;
  float w=unit*(mm>.26?min(1.+mm*2.2,6.):1.15);
  float m=texelFetch(marks, ivec2(int(id)%1024, int(id)/1024), 0).r; if(m>.1) w+=2.*unit;
  vec2 corner=vec2(float(gl_VertexID&1), float(gl_VertexID>>1)*2.-1.);
  gl_Position=mix(p,q,corner.x);
  gl_Position.xy+=(vec2(-d.y,d.x)*corner.y+d*(corner.x*2.-1.)*.5)*w/size;
  vColor=picking>.5?idColor(id,128.):shade(color,style.w*255.,id,s);
}`;
const FRAG = `#version 300 es
precision mediump float; flat in vec4 vColor; uniform float opaque; out vec4 o;
void main(){ o=vColor; if(opaque>.5) return; }`;

export class View {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Prohlížeč nepodporuje WebGL2.');
    this.tri = this.program(TRI); this.line = this.program(LINE);
    this.sets = {};
    this.target = [0, 0, 0]; this.zoom = 1; this.yaw = 0; this.pitch = 0; this.light = false;
    this.radius = 1; this.solid = false;
    this.layerTex = this.texture(); this.markTex = this.texture();
    this.setLayers([]); this.setMarks(1, []);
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
  fill(tex, values) {
    const gl = this.gl, h = Math.max(1, Math.ceil(values.length / 1024)), d = new Uint8Array(1024 * h); d.set(values);
    gl.bindTexture(gl.TEXTURE_2D, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1024, h, 0, gl.RED, gl.UNSIGNED_BYTE, d);
    this.redraw();
  }
  /** 0 skrytá, 1 ztlumená, 2 plná */
  setLayers(states) { this.states = states; this.fill(this.layerTex, states.map(s => s * 127)); }
  setMarks(count, marked, selected = -1) {
    const v = new Uint8Array(Math.max(1, count)); for (const i of marked) v[i] = 128; if (selected >= 0) v[selected] = 255; this.fill(this.markTex, v);
  }
  load({ info, fills, lines, texts }) {
    const gl = this.gl;
    for (const s of Object.values(this.sets)) { gl.deleteBuffer(s.buf); gl.deleteVertexArray(s.vao); }
    this.info = info; this.data = { fills, lines, texts };
    const make = (data, stride, attrs) => {
      const vao = gl.createVertexArray(), buf = gl.createBuffer();
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      attrs.forEach(([n, type, norm, off], i) => {
        gl.enableVertexAttribArray(i);
        if (type === gl.UNSIGNED_INT) gl.vertexAttribIPointer(i, n, type, stride, off); else gl.vertexAttribPointer(i, n, type, norm, stride, off);
        if (stride === 40) gl.vertexAttribDivisor(i, 1);
      });
      gl.bindVertexArray(null);
      return { vao, buf, n: data.length / stride };
    };
    const F = gl.FLOAT, U = gl.UNSIGNED_BYTE, B = gl.BYTE, I = gl.UNSIGNED_INT;
    const t = [[3, F, false, 0], [4, U, true, 12], [4, B, true, 16], [1, I, false, 20], [1, I, false, 24]];
    this.sets = { fills: make(fills, 28, t), texts: make(texts, 28, t), lines: make(lines, 40, [[3, F, false, 0], [3, F, false, 12], [4, U, true, 24], [4, U, true, 28], [1, I, false, 32], [1, I, false, 36]]) };
    this.solid = false;
    for (let i = 19; i < fills.length; i += 28) if (fills[i] & 2) { this.solid = true; break; }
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
    const bg = this.light ? [1, 1, 1] : [.106, .125, .141]; gl.uniform3fv(u.paper, bg); gl.uniform3fv(u.ink, this.light ? [.07, .08, .09] : [1, 1, 1]);
    gl.uniform1i(u.layers, 0); gl.uniform1i(u.marks, 1); gl.uniform1f(u.opaque, 1);
    if (u.size) { gl.uniform2f(u.size, w, h); gl.uniform1f(u.unit, this.ratio * (picking ? 1.5 : 1)); }
  }
  pass(w, h, shift, picking) {
    const gl = this.gl, s = this.sets; if (!s.fills) return;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.layerTex); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.markTex); gl.activeTexture(gl.TEXTURE0);
    if (this.solid) { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); } else gl.disable(gl.DEPTH_TEST);
    if (picking) gl.disable(gl.BLEND); else { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); }
    this.uniforms(this.tri, w, h, shift, picking); gl.uniform1f(this.tri.u.bias, 0);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 2);
    gl.bindVertexArray(s.fills.vao); gl.drawArrays(gl.TRIANGLES, 0, s.fills.n);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    this.uniforms(this.line, w, h, shift, picking); gl.uniform1f(this.line.u.bias, 2e-6);
    gl.bindVertexArray(s.lines.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.lines.n);
    this.uniforms(this.tri, w, h, shift, picking); gl.uniform1f(this.tri.u.bias, 4e-6);
    gl.bindVertexArray(s.texts.vao); gl.drawArrays(gl.TRIANGLES, 0, s.texts.n);
    gl.bindVertexArray(null);
  }
  draw() {
    const gl = this.gl, c = this.canvas; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, c.width, c.height);
    gl.clearColor(...(this.light ? [1, 1, 1] : [.106, .125, .141]), 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.pass(c.width, c.height, [0, 0], false);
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
    if (this.data) { scan(this.data.fills, 28, 1, 5); scan(this.data.texts, 28, 1, 5); scan(this.data.lines, 40, 2, 8); }
    return lo[0] <= hi[0] ? [lo, hi] : null;
  }
  fit(box) {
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
    this.zoom = Math.min(this.canvas.clientWidth / w, this.canvas.clientHeight / h) * .88; this.redraw();
  }
  /** Přepnutí do 3D: otáčet kolem toho, co je právě uprostřed. */
  set3d(on) {
    if (on) {
      const hw = this.canvas.clientWidth / 2 / this.zoom, hh = this.canvas.clientHeight / 2 / this.zoom, z = [];
      for (const [d, stride] of [[this.data?.fills, 7], [this.data?.lines, 10]]) {
        if (!d) continue; const f = new Float32Array(d.buffer, d.byteOffset, d.length >> 2), step = stride * Math.max(1, Math.floor(f.length / stride / 200000));
        for (let i = 0; i < f.length; i += step) if (Math.abs(f[i] - this.target[0]) < hw && Math.abs(f[i + 1] - this.target[1]) < hh) z.push(f[i + 2]);
      }
      if (z.length) { z.sort((a, b) => a - b); this.target[2] = z[z.length >> 1]; }
      this.yaw = -.6; this.pitch = 1;
    } else { this.yaw = 0; this.pitch = 0; }
    this.redraw();
  }
}
