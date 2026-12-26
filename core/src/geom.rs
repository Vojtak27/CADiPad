//! Oříznutí, prodloužení, odsazení a zaoblení čar. Všechno v půdorysu.

use acadrust::entities::{Arc, EntityType, Line, LwPolyline, LwVertex};
use acadrust::types::{Vector2, Vector3};
use std::f64::consts::{PI, TAU};

type P = [f64; 2];
const EPS: f64 = 1e-7;

fn sub(a: P, b: P) -> P { [a[0] - b[0], a[1] - b[1]] }
fn add(a: P, b: P) -> P { [a[0] + b[0], a[1] + b[1]] }
fn mul(a: P, k: f64) -> P { [a[0] * k, a[1] * k] }
fn dot(a: P, b: P) -> f64 { a[0] * b[0] + a[1] * b[1] }
fn cross(a: P, b: P) -> f64 { a[0] * b[1] - a[1] * b[0] }
fn len(a: P) -> f64 { a[0].hypot(a[1]) }
fn unit(a: P) -> P { let l = len(a); if l > 0.0 { mul(a, 1.0 / l) } else { [1.0, 0.0] } }

/// Úsek křivky: rovný, nebo kruhový oblouk zadaný vyboulením.
#[derive(Clone, Copy, Debug)]
pub struct Seg { pub a: P, pub b: P, pub bulge: f64, pub width: [f64; 2] }

struct Circle { c: P, r: f64, start: f64, sweep: f64 }

impl Seg {
    fn circle(&self) -> Option<Circle> {
        if self.bulge.abs() < 1e-9 { return None; }
        let sweep = 4.0 * self.bulge.atan();
        let d = sub(self.b, self.a);
        let h = len(d) / 2.0 / (sweep / 2.0).tan();
        let c = add(mul(add(self.a, self.b), 0.5), mul(unit([-d[1], d[0]]), h));
        let s = sub(self.a, c);
        Some(Circle { c, r: len(s), start: s[1].atan2(s[0]), sweep })
    }
    pub fn at(&self, t: f64) -> P {
        match self.circle() {
            None => add(self.a, mul(sub(self.b, self.a), t)),
            Some(k) => { let g = k.start + k.sweep * t; [k.c[0] + k.r * g.cos(), k.c[1] + k.r * g.sin()] }
        }
    }
    fn param(&self, p: P) -> f64 {
        match self.circle() {
            None => { let d = sub(self.b, self.a); dot(sub(p, self.a), d) / dot(d, d).max(1e-300) }
            Some(k) => {
                let v = sub(p, k.c);
                let mut g = (v[1].atan2(v[0]) - k.start) * k.sweep.signum();
                g = g.rem_euclid(TAU);
                let s = k.sweep.abs();
                // Body těsně před začátkem nejsou o celou otáčku dál.
                if g > s + (TAU - s) / 2.0 { g -= TAU; }
                g / s
            }
        }
    }
    fn nearest(&self, p: P) -> (f64, f64) {
        let t = self.param(p).clamp(0.0, 1.0);
        (t, len(sub(self.at(t), p)))
    }
    fn direction(&self, t: f64) -> P {
        match self.circle() {
            None => unit(sub(self.b, self.a)),
            Some(k) => { let r = unit(sub(self.at(t), k.c)); mul([-r[1], r[0]], k.sweep.signum()) }
        }
    }
    fn part(&self, t0: f64, t1: f64) -> Seg {
        let w = |t: f64| self.width[0] + (self.width[1] - self.width[0]) * t;
        Seg { a: self.at(t0), b: self.at(t1), bulge: if self.bulge.abs() < 1e-9 { 0.0 } else { (self.bulge.atan() * (t1 - t0)).tan() }, width: [w(t0), w(t1)] }
    }
}

/// Průsečíky nosičů (celé přímky a kružnice).
fn meet(x: &Seg, y: &Seg) -> Vec<P> {
    let line_circle = |a: P, d: P, k: &Circle| -> Vec<P> {
        let u = unit(d); let m = dot(sub(k.c, a), u); let f = add(a, mul(u, m)); let h = len(sub(k.c, f));
        if h > k.r + EPS { return vec![]; }
        let s = (k.r * k.r - h * h).max(0.0).sqrt();
        vec![add(f, mul(u, s)), add(f, mul(u, -s))]
    };
    match (x.circle(), y.circle()) {
        (None, None) => {
            let (d, e) = (sub(x.b, x.a), sub(y.b, y.a)); let c = cross(d, e);
            if c.abs() < 1e-12 * len(d) * len(e) || c == 0.0 { return vec![]; }
            vec![add(x.a, mul(d, cross(sub(y.a, x.a), e) / c))]
        }
        (None, Some(k)) => line_circle(x.a, sub(x.b, x.a), &k),
        (Some(k), None) => line_circle(y.a, sub(y.b, y.a), &k),
        (Some(k), Some(l)) => {
            let d = sub(l.c, k.c); let s = len(d);
            if s < EPS || s > k.r + l.r + EPS || s < (k.r - l.r).abs() - EPS { return vec![]; }
            let m = (s * s + k.r * k.r - l.r * l.r) / (2.0 * s); let h = (k.r * k.r - m * m).max(0.0).sqrt();
            let u = unit(d); let f = add(k.c, mul(u, m)); let n = [-u[1], u[0]];
            vec![add(f, mul(n, h)), add(f, mul(n, -h))]
        }
    }
}

#[derive(Clone, Debug)]
pub struct Path { pub segs: Vec<Seg>, pub closed: bool, z: [f64; 2], base: P }

impl Path {
    /// Čára, oblouk, kružnice nebo lehká křivka v souřadnicích posunutých o `base`.
    pub fn of(e: &EntityType, base: P) -> Option<Path> {
        let up = |n: &Vector3| (n.x.abs() < 1e-9 && n.y.abs() < 1e-9 && n.z > 0.0).then_some(());
        let l = |x: f64, y: f64| sub([x, y], base);
        let seg = |a, b, bulge| Seg { a, b, bulge, width: [0.0; 2] };
        match e {
            EntityType::Line(e) => Some(Path { segs: vec![seg(l(e.start.x, e.start.y), l(e.end.x, e.end.y), 0.0)], closed: false, z: [e.start.z, e.end.z], base }),
            EntityType::Arc(e) => {
                up(&e.normal)?;
                let on = |g: f64| add(l(e.center.x, e.center.y), [e.radius * g.cos(), e.radius * g.sin()]);
                let mut s = (e.end_angle - e.start_angle).rem_euclid(TAU);
                if s < 1e-9 { s = TAU; }
                let half = e.start_angle + s / 2.0; let b = (s / 8.0).tan();
                Some(Path { segs: vec![seg(on(e.start_angle), on(half), b), seg(on(half), on(e.start_angle + s), b)], closed: false, z: [e.center.z; 2], base })
            }
            EntityType::Circle(e) => {
                up(&e.normal)?;
                let c = l(e.center.x, e.center.y); let (p, q) = (add(c, [e.radius, 0.0]), add(c, [-e.radius, 0.0]));
                Some(Path { segs: vec![seg(p, q, 1.0), seg(q, p, 1.0)], closed: true, z: [e.center.z; 2], base })
            }
            EntityType::LwPolyline(e) => {
                up(&e.normal)?;
                let n = e.vertices.len();
                let count = if e.is_closed { n } else { n.saturating_sub(1) };
                let segs = (0..count).map(|i| { let (v, w) = (&e.vertices[i], &e.vertices[(i + 1) % n]);
                    Seg { a: l(v.location.x, v.location.y), b: l(w.location.x, w.location.y), bulge: v.bulge, width: [v.start_width, v.end_width] } })
                    .filter(|s| len(sub(s.a, s.b)) > 1e-12).collect::<Vec<_>>();
                (!segs.is_empty()).then_some(Path { segs, closed: e.is_closed, z: [e.elevation; 2], base })
            }
            _ => None,
        }
    }

    pub fn nearest(&self, p: P) -> (f64, f64) {
        let mut best = (0.0, f64::MAX);
        for (i, s) in self.segs.iter().enumerate() { let (t, d) = s.nearest(p); if d < best.1 { best = (i as f64 + t, d); } }
        best
    }

    fn cut(&self, from: f64, to: f64) -> Vec<Seg> {
        let mut out = Vec::new();
        let (a, b) = (from.floor() as usize, to.floor() as usize);
        for i in a..=b.min(self.segs.len().saturating_sub(1)) {
            let (t0, t1) = (if i == a { from - i as f64 } else { 0.0 }, if i == b { to - i as f64 } else { 1.0 });
            let s = self.segs[i].part(t0, t1);
            if len(sub(s.a, s.b)) > EPS { out.push(s); }
        }
        out
    }

    fn crossings(&self, others: &[Path]) -> Vec<f64> {
        let mut out = Vec::new();
        let boxes: Vec<[f64; 4]> = self.segs.iter().map(extent).collect();
        for s in others.iter().flat_map(|o| &o.segs) {
            let e = extent(s);
            for (i, mine) in self.segs.iter().enumerate() {
                let b = &boxes[i];
                if e[0] > b[2] + EPS || e[2] < b[0] - EPS || e[1] > b[3] + EPS || e[3] < b[1] - EPS { continue; }
                for p in meet(mine, s) {
                    let ((t, d), (_, f)) = (mine.nearest(p), s.nearest(p));
                    if d < 1e-6 && f < 1e-6 { out.push(i as f64 + t); }
                }
            }
        }
        out.sort_by(f64::total_cmp);
        out.dedup_by(|a, b| (*a - *b).abs() < 1e-7);
        out
    }

    /// Odstraní kus, na který uživatel klepl; vrací, co zbylo.
    pub fn trim(&self, others: &[Path], click: P) -> Option<Vec<Path>> {
        let n = self.segs.len() as f64;
        let cuts = self.crossings(others);
        let u = self.nearest(click).0;
        let keep = |segs: Vec<Seg>| (!segs.is_empty()).then(|| Path { segs, closed: false, ..self.clone() });
        if self.closed {
            if cuts.len() < 2 { return None; }
            let hi = cuts.iter().copied().find(|c| *c > u).unwrap_or(cuts[0]);
            let lo = cuts.iter().rev().copied().find(|c| *c <= u).unwrap_or(*cuts.last()?);
            let segs = if hi < lo { self.cut(hi, lo) } else { let mut s = self.cut(hi, n); s.extend(self.cut(0.0, lo)); s };
            return Some(keep(segs).into_iter().collect());
        }
        let lo = cuts.iter().rev().copied().find(|c| *c <= u && *c > 1e-7);
        let hi = cuts.iter().copied().find(|c| *c > u && *c < n - 1e-7);
        if lo.is_none() && hi.is_none() { return None; }
        let part = |a: f64, b: f64| keep(self.cut(a, b)).map(|mut p| { let z = |t: f64| self.z[0] + (self.z[1] - self.z[0]) * t / n; p.z = [z(a), z(b)]; p });
        Some([lo.and_then(|l| part(0.0, l)), hi.and_then(|h| part(h, n))].into_iter().flatten().collect())
    }

    /// Prodlouží rovný konec blíž ke klepnutí k nejbližší čáře.
    pub fn extend(&self, others: &[Path], click: P) -> Option<Path> {
        if self.closed { return None; }
        let mut out = self.clone();
        let (first, last) = (*self.segs.first()?, *self.segs.last()?);
        let front = len(sub(first.a, click)) < len(sub(last.b, click));
        let (end, d, s) = if front { (first.a, mul(first.direction(0.0), -1.0), first) } else { (last.b, last.direction(1.0), last) };
        if s.bulge.abs() > 1e-9 { return None; }
        let ray = Seg { a: end, b: add(end, d), bulge: 0.0, width: [0.0; 2] };
        let mut best = f64::MAX;
        for o in others.iter().flat_map(|o| &o.segs) {
            for p in meet(&ray, o) { let t = dot(sub(p, end), d); if t > 1e-6 && t < best && o.nearest(p).1 < 1e-6 { best = t; } }
        }
        if best == f64::MAX { return None; }
        let p = add(end, mul(d, best));
        let grow = best / len(sub(s.b, s.a));
        if self.segs.len() == 1 { let dz = (self.z[1] - self.z[0]) * grow; if front { out.z[0] -= dz } else { out.z[1] += dz } }
        if front { out.segs[0].a = p } else { out.segs.last_mut()?.b = p }
        Some(out)
    }

    /// Rovnoběžka ve vzdálenosti `d` na straně bodu `side`.
    pub fn offset(&self, d: f64, side: P) -> Option<Path> {
        let u = self.nearest(side).0; let i = (u.floor() as usize).min(self.segs.len() - 1); let t = u - i as f64;
        let s = &self.segs[i];
        let k = if cross(s.direction(t), sub(side, s.at(t))) >= 0.0 { d } else { -d };
        let mut moved = Vec::new();
        for s in &self.segs {
            let n = |t: f64| { let g = s.direction(t); mul([-g[1], g[0]], k) };
            if let Some(c) = s.circle() { if c.r - k * c.sweep.signum() < 1e-6 { return None; } }
            moved.push(Seg { a: add(s.a, n(0.0)), b: add(s.b, n(1.0)), ..*s });
        }
        let n = moved.len(); let mut out = moved.clone(); let mut links: Vec<(usize, Seg)> = Vec::new();
        for i in 0..if self.closed { n } else { n - 1 } {
            let j = (i + 1) % n; let (x, y) = (moved[i], moved[j]);
            if len(sub(x.b, y.a)) < 1e-6 { continue; }
            let mid = mul(add(x.b, y.a), 0.5);
            match meet(&x, &y).into_iter().min_by(|p, q| len(sub(*p, mid)).total_cmp(&len(sub(*q, mid)))).filter(|p| len(sub(*p, self.segs[i].b)) < d.abs() * 12.0) {
                Some(p) => { out[i].b = p; out[j].a = p; }
                None => links.push((i, Seg { a: x.b, b: y.a, bulge: 0.0, width: [0.0; 2] })),
            }
        }
        for (s, m) in out.iter_mut().zip(&moved) {
            if m.bulge.abs() > 1e-9 { let g = m.param(s.b) - m.param(s.a); if g <= 0.0 { return None; } s.bulge = (m.bulge.atan() * g).tan(); }
            else if dot(sub(s.b, s.a), sub(m.b, m.a)) <= 0.0 { return None; }
        }
        for (i, l) in links.into_iter().rev() { out.insert(i + 1, l); }
        Some(Path { segs: out, ..self.clone() })
    }

    /// Zpět na prvek výkresu, vlastnosti převezme z `model`.
    pub fn entity(&self, model: &EntityType) -> EntityType {
        let w = |p: P| add(p, self.base);
        let one = self.segs.len() == 1 || self.segs.windows(2).all(|x| match (x[0].circle(), x[1].circle()) { (Some(a), Some(b)) => len(sub(a.c, b.c)) < 1e-6 && (a.r - b.r).abs() < 1e-6, _ => false });
        let common = model.common().clone();
        match model {
            EntityType::Line(_) => {
                let (a, b) = (w(self.segs[0].a), w(self.segs[0].b));
                let mut e = Line::from_points(Vector3::new(a[0], a[1], self.z[0]), Vector3::new(b[0], b[1], self.z[1]));
                e.common = common; EntityType::Line(e)
            }
            EntityType::Circle(c) if self.closed => {
                let k = self.segs[0].circle().map_or(c.radius, |k| k.r);
                let mut c = c.clone(); c.radius = k; EntityType::Circle(c)
            }
            EntityType::Arc(_) | EntityType::Circle(_) if one => {
                let k = self.segs[0].circle().unwrap_or(Circle { c: self.segs[0].a, r: 0.0, start: 0.0, sweep: 0.0 });
                let total: f64 = self.segs.iter().filter_map(|s| s.circle()).map(|k| k.sweep).sum();
                let (s, e) = if total >= 0.0 { (k.start, k.start + total) } else { (k.start + total, k.start) };
                let c = w(k.c); let mut a = Arc::new();
                a.center = Vector3::new(c[0], c[1], self.z[0]); a.radius = k.r; a.start_angle = s.rem_euclid(TAU); a.end_angle = e.rem_euclid(TAU);
                a.common = common; EntityType::Arc(a)
            }
            _ => {
                let mut p = match model { EntityType::LwPolyline(p) => p.clone(), _ => LwPolyline::new() };
                p.common = common; p.is_closed = self.closed; p.elevation = self.z[0]; p.vertices.clear();
                let vertex = |q: P, s: Option<&Seg>| { let q = w(q); let mut v = LwVertex::new(Vector2::new(q[0], q[1])); if let Some(s) = s { v.bulge = s.bulge; v.start_width = s.width[0]; v.end_width = s.width[1]; } v };
                for s in &self.segs { p.vertices.push(vertex(s.a, Some(s))); }
                if !self.closed { p.vertices.push(vertex(self.segs[self.segs.len() - 1].b, None)); }
                EntityType::LwPolyline(p)
            }
        }
    }

    /// Zaoblení rohu dvou úseček: upravené úsečky a oblouk (při nulovém poloměru jen roh).
    pub fn fillet(&self, click: P, other: &Path, click2: P, r: f64) -> Option<(Path, Path, Option<[f64; 5]>)> {
        if self.segs.len() != 1 || other.segs.len() != 1 { return None; }
        let (s, o) = (self.segs[0], other.segs[0]);
        if s.bulge != 0.0 || o.bulge != 0.0 { return None; }
        let x = *meet(&s, &o).first()?;
        let arm = |s: &Seg, c: P| { let d = s.direction(0.0); let side = dot(sub(c, x), d); if side >= 0.0 { d } else { mul(d, -1.0) } };
        let (u, v) = (arm(&s, click), arm(&o, click2));
        let half = dot(u, v).clamp(-1.0, 1.0).acos() / 2.0;
        if half < 1e-6 || (half - PI / 2.0).abs() < 1e-9 { return None; }
        let t = r / half.tan();
        let end = |p: &Path, s: Seg, d: P| {
            let mut q = p.clone(); let new = add(x, mul(d, t));
            let far_b = dot(sub(s.b, x), d) > dot(sub(s.a, x), d);
            if dot(sub(if far_b { s.b } else { s.a }, x), d) <= t + EPS { return None; }
            if far_b { q.segs[0].a = new } else { q.segs[0].b = new }
            Some(q)
        };
        let (p, q) = (end(self, s, u)?, end(other, o, v)?);
        if r <= 0.0 { return Some((p, q, None)); }
        let c = add(x, mul(unit(add(u, v)), r / half.sin()));
        let ang = |d: P| { let v = sub(add(x, mul(d, t)), c); v[1].atan2(v[0]) };
        let (a, b) = (ang(u), ang(v));
        let (a, b) = if (b - a).rem_euclid(TAU) < PI { (a, b) } else { (b, a) };
        let c = add(c, self.base);
        Some((p, q, Some([c[0], c[1], r, a.rem_euclid(TAU), b.rem_euclid(TAU)])))
    }
}

/// Zaoblení vrcholu křivky.
pub fn round_vertex(p: &mut LwPolyline, i: usize, r: f64) -> bool {
    let n = p.vertices.len();
    if n < 3 || (!p.is_closed && (i == 0 || i + 1 == n)) { return false; }
    let at = |k: usize| [p.vertices[k].location.x, p.vertices[k].location.y];
    let (prev, next) = ((i + n - 1) % n, (i + 1) % n);
    if p.vertices[prev].bulge != 0.0 || p.vertices[i].bulge != 0.0 { return false; }
    let x = at(i); let (u, v) = (sub(at(prev), x), sub(at(next), x));
    let turn = cross(mul(u, -1.0), v); let half = dot(unit(u), unit(v)).clamp(-1.0, 1.0).acos() / 2.0;
    let t = r / half.tan();
    if turn == 0.0 || !(t > 0.0) || t >= len(u) || t >= len(v) { return false; }
    let (a, b) = (add(x, mul(unit(u), t)), add(x, mul(unit(v), t)));
    let mut w = p.vertices[i].clone();
    p.vertices[i].location = Vector2::new(a[0], a[1]);
    p.vertices[i].bulge = ((PI - 2.0 * half) / 4.0).tan() * turn.signum();
    w.location = Vector2::new(b[0], b[1]); w.bulge = 0.0;
    p.vertices.insert(i + 1, w);
    true
}

/// Oblouk třemi body: střed, poloměr, začátek a konec proti směru hodin.
pub fn arc3(a: P, b: P, c: P) -> Option<[f64; 5]> {
    let (u, v) = (sub(b, a), sub(c, a)); let d = 2.0 * cross(u, v);
    if d.abs() < 1e-12 { return None; }
    let m = [(v[1] * dot(u, u) - u[1] * dot(v, v)) / d, (u[0] * dot(v, v) - v[0] * dot(u, u)) / d];
    let o = add(a, m); let g = |p: P| { let q = sub(p, o); q[1].atan2(q[0]).rem_euclid(TAU) };
    let (s, e) = if d > 0.0 { (g(a), g(c)) } else { (g(c), g(a)) };
    Some([o[0], o[1], len(m), s, e])
}

fn extent(s: &Seg) -> [f64; 4] {
    match s.circle() {
        Some(k) => [k.c[0] - k.r, k.c[1] - k.r, k.c[0] + k.r, k.c[1] + k.r],
        None => [s.a[0].min(s.b[0]), s.a[1].min(s.b[1]), s.a[0].max(s.b[0]), s.a[1].max(s.b[1])],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(a: P, b: P) -> Path { Path { segs: vec![Seg { a, b, bulge: 0.0, width: [0.0; 2] }], closed: false, z: [0.0; 2], base: [0.0; 2] } }
    fn near(a: P, b: P) { assert!(len(sub(a, b)) < 1e-6, "{a:?} {b:?}"); }
    #[test]
    fn trims() {
        let l = line([0.0, 0.0], [10.0, 0.0]);
        let o = [line([3.0, -1.0], [3.0, 1.0]), line([7.0, -1.0], [7.0, 1.0])];
        let r = l.trim(&o, [5.0, 0.1]).unwrap();
        assert_eq!(r.len(), 2); near(r[0].segs[0].b, [3.0, 0.0]); near(r[1].segs[0].a, [7.0, 0.0]);
        assert_eq!(l.trim(&o, [1.0, 0.0]).unwrap().len(), 1);
        let c = acadrust::entities::Circle::from_center_radius(Vector3::new(0.0, 0.0, 0.0), 5.0);
        let c = EntityType::Circle(c); let p = Path::of(&c, [0.0; 2]).unwrap();
        let r = p.trim(&[line([-9.0, 3.0], [9.0, 3.0])], [0.0, 5.0]).unwrap();
        let EntityType::Arc(a) = r[0].entity(&c) else { panic!() };
        let sweep = (a.end_angle - a.start_angle).rem_euclid(TAU);
        assert!((sweep - (PI + 2.0 * 0.6f64.asin())).abs() < 1e-6, "{sweep}");
    }
    #[test]
    fn extends_and_fillets() {
        let e = line([0.0, 0.0], [2.0, 0.0]).extend(&[line([5.0, -1.0], [5.0, 4.0]), line([4.0, 1.0], [4.0, 4.0])], [2.0, 0.0]).unwrap();
        near(e.segs[0].b, [5.0, 0.0]);
        let (a, b, k) = line([0.0, 0.0], [8.0, 0.0]).fillet([1.0, 0.0], &line([10.0, 2.0], [10.0, 9.0]), [10.0, 8.0], 1.0).unwrap();
        near(a.segs[0].b, [9.0, 0.0]); near(b.segs[0].a, [10.0, 1.0]); let k = k.unwrap(); near([k[0], k[1]], [9.0, 1.0]);
        assert!(((k[4] - k[3]).rem_euclid(TAU) - PI / 2.0).abs() < 1e-6);
    }
    #[test]
    fn offsets() {
        let mut p = LwPolyline::new(); for q in [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]] { p.add_point(Vector2::new(q[0], q[1])); } p.is_closed = true;
        assert!(round_vertex(&mut p, 1, 2.0));
        let e = EntityType::LwPolyline(p); let o = Path::of(&e, [0.0; 2]).unwrap().offset(1.0, [5.0, 5.0]).unwrap();
        near(o.segs[0].a, [1.0, 1.0]); near(o.segs[0].b, [8.0, 1.0]); near(o.segs[1].b, [9.0, 2.0]);
        assert!((o.segs[1].circle().unwrap().r - 1.0).abs() < 1e-6);
        let k = arc3([1.0, 0.0], [0.0, 1.0], [-1.0, 0.0]).unwrap(); near([k[0], k[1]], [0.0, 0.0]); assert!((k[4] - PI).abs() < 1e-9);
    }
}
