//! Písma: náhrada chybějících a převod TrueType znaků na trojúhelníky.

use acadrust::entities::EntityType;
use acadrust::render::GlyphRun;
use acadrust::types::Vector3;
use acadrust::CadDocument;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const SANS: &[u8] = include_bytes!("../fonts/LiberationSans-Regular.ttf");
const NARROW: &[u8] = include_bytes!("../fonts/LiberationSansNarrow-Regular.ttf");
const SANS_NAME: &str = "cadipad-sans.ttf";
const NARROW_NAME: &str = "cadipad-narrow.ttf";

pub fn builtin_fonts() -> Vec<(String, Vec<u8>)> {
    vec![(SANS_NAME.into(), cap_height_font(SANS.to_vec())), (NARROW_NAME.into(), cap_height_font(NARROW.to_vec()))]
}

/// CAD měří výšku textu po velkém písmenu, TrueType po celém čtverci písma.
/// Změna jednotek na em v hlavičce srovná výšku i šířky znaků najednou.
pub fn cap_height_font(mut bytes: Vec<u8>) -> Vec<u8> {
    let found = ttf_parser::Face::parse(&bytes, 0).ok().and_then(|f| {
        let cap = f.glyph_index('H').and_then(|g| f.glyph_bounding_box(g)).map(|b| b.y_max)?;
        let head = f.raw_face().table_records.into_iter().find(|t| t.tag == ttf_parser::Tag::from_bytes(b"head"))?;
        Some((cap, head.offset as usize + 18))
    });
    if let Some((cap, at)) = found {
        if (16..=16384).contains(&cap) && at + 2 <= bytes.len() {
            bytes[at..at + 2].copy_from_slice(&(cap as u16).to_be_bytes());
        }
    }
    bytes
}

pub fn is_plot_style(name: &str) -> bool {
    let n = name.to_lowercase();
    n.ends_with(".ctb") || n.ends_with(".stb")
}

fn stem(name: &str) -> String {
    let file = name.rsplit(['/', '\\']).next().unwrap_or(name).to_lowercase();
    file.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or(file)
}

/// Styly, jejichž písmo uživatel nenahrál, dostanou vestavěné s českou
/// diakritikou. Vrací názvy chybějících písem.
pub fn substitute_fonts(doc: &mut CadDocument, own: &[(String, Vec<u8>)]) -> Vec<String> {
    let mut missing: Vec<String> = Vec::new();
    // Styly bez jediného textu nehlásit: šablony jich nesou desítky.
    let mut used: HashSet<String> = HashSet::new();
    for e in doc.entities() {
        match e {
            EntityType::Text(t) => { used.insert(t.style.to_lowercase()); }
            EntityType::MText(t) => { used.insert(t.style.to_lowercase()); }
            EntityType::Insert(i) => used.extend(i.attributes.iter().map(|a| a.text_style.to_lowercase())),
            _ => {}
        }
    }
    for style in doc.text_styles.iter_mut() {
        if style.is_shape_file {
            continue; // značky v typech čar nahradit písmenem nelze
        }
        let names = [&style.font_file, &style.true_type_font];
        if names.iter().any(|n| !n.is_empty() && own.iter().any(|(o, _)| !is_plot_style(o) && stem(o) == stem(n))) {
            continue;
        }
        let wanted = names.into_iter().find(|n| !n.is_empty()).cloned().unwrap_or_default();
        let truetype = !style.true_type_font.is_empty() || wanted.to_lowercase().ends_with(".ttf");
        if used.contains(&style.name.to_lowercase()) && !wanted.is_empty() && !missing.contains(&wanted) {
            missing.push(wanted);
        }
        let slim = [&style.font_file, &style.true_type_font].iter().any(|n| {
            let n = n.to_lowercase();
            n.contains("narrow") || n.starts_with("arialn") || n.contains("isocp") || n.contains("condensed")
        });
        style.font_file = if truetype && !slim { SANS_NAME } else { NARROW_NAME }.into();
        style.true_type_font.clear();
        style.big_font_file.clear();
    }
    missing
}

type Glyph = (Vec<[f64; 2]>, f64);

pub struct Faces<'a> {
    faces: HashMap<&'a str, ttf_parser::Face<'a>>,
    glyphs: HashMap<(String, char), Arc<Glyph>>,
}

impl<'a> Faces<'a> {
    pub fn new(fonts: &'a [(String, Arc<[u8]>)]) -> Self {
        let faces = fonts.iter().filter_map(|(n, b)| Some((n.as_str(), ttf_parser::Face::parse(b, 0).ok()?))).collect();
        Self { faces, glyphs: HashMap::new() }
    }

    fn glyph(&mut self, font: &str, ch: char) -> Option<Arc<Glyph>> {
        let key = (font.to_string(), ch);
        if let Some(g) = self.glyphs.get(&key) {
            return Some(g.clone());
        }
        let face = self.faces.get(font)?;
        let em = f64::from(face.units_per_em());
        let id = face.glyph_index(ch).unwrap_or_default();
        let mut outline = Outline::default();
        face.outline_glyph(id, &mut outline);
        let advance = f64::from(face.glyph_hor_advance(id).unwrap_or(0)) / em;
        let glyph = Arc::new((outline.triangles(em), advance));
        self.glyphs.insert(key, glyph.clone());
        Some(glyph)
    }

    pub fn triangles(&mut self, run: &GlyphRun) -> Vec<Vector3> {
        let wf = run.width_factor.abs();
        let mut pen = 0.0;
        let mut flat = Vec::new();
        for ch in run.text.chars() {
            let Some(g) = self.glyph(&run.font, ch) else { return Vec::new() };
            flat.extend(g.0.iter().map(|p| [(pen + p[0]) * wf, p[1]]));
            pen += g.1;
        }
        let width = pen * wf;
        let dx = match run.horizontal {
            1 | 4 => -width / 2.0,
            2 => -width,
            _ => 0.0,
        };
        let dy = match run.vertical {
            2 | 4 => -0.5,
            3 => -1.0,
            _ => 0.0,
        };
        let slant = run.oblique.tan();
        flat.into_iter()
            .map(|[x, y]| {
                let (mut x, mut y) = ((x + dx) * run.height, (y + dy) * run.height);
                if run.backward {
                    x = -x;
                }
                if run.upside_down {
                    y = -y;
                }
                x += y * slant;
                run.anchor + run.axis_x * x + run.axis_y * y
            })
            .collect()
    }
}

#[derive(Default)]
struct Outline {
    rings: Vec<Vec<[f64; 2]>>,
}

impl Outline {
    fn last(&self) -> [f64; 2] {
        self.rings.last().and_then(|r| r.last()).copied().unwrap_or_default()
    }
    fn push(&mut self, p: [f64; 2]) {
        if let Some(r) = self.rings.last_mut() {
            r.push(p);
        }
    }
    fn triangles(self, em: f64) -> Vec<[f64; 2]> {
        let area = |r: &[[f64; 2]]| -> f64 {
            (0..r.len()).map(|i| { let (a, b) = (r[i], r[(i + 1) % r.len()]); a[0] * b[1] - b[0] * a[1] }).sum::<f64>() / 2.0
        };
        let inside = |p: [f64; 2], r: &[[f64; 2]]| {
            let mut c = false;
            for i in 0..r.len() {
                let (a, b) = (r[i], r[(i + 1) % r.len()]);
                if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] {
                    c = !c;
                }
            }
            c
        };
        let rings: Vec<_> = self.rings.into_iter().filter(|r| r.len() > 2 && area(r).abs() > 1e-6).collect();
        // TrueType: vnější obrys po směru hodin, díra proti; OpenType naopak.
        let biggest = rings.iter().map(|r| area(r)).max_by(|a, b| a.abs().total_cmp(&b.abs())).unwrap_or(0.0);
        let (outer, holes): (Vec<_>, Vec<_>) = rings.into_iter().partition(|r| area(r).signum() == biggest.signum());
        let mut out = Vec::new();
        for ring in &outer {
            let mut points = ring.clone();
            let mut starts: Vec<u32> = Vec::new();
            for h in holes.iter().filter(|h| inside(h[0], ring)) {
                starts.push(points.len() as u32);
                points.extend_from_slice(h);
            }
            let mut idx: Vec<u32> = Vec::new();
            earcut::Earcut::new().earcut(points.iter().copied(), &starts, &mut idx);
            out.extend(idx.into_iter().map(|i| { let p = points[i as usize]; [p[0] / em, p[1] / em] }));
        }
        out
    }
}

impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.rings.push(vec![[x.into(), y.into()]]);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push([x.into(), y.into()]);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let (a, b, c) = (self.last(), [f64::from(x1), f64::from(y1)], [f64::from(x), f64::from(y)]);
        for i in 1..=4 {
            let t = f64::from(i) / 4.0;
            let f = |k: usize| (1.0 - t).powi(2) * a[k] + 2.0 * t * (1.0 - t) * b[k] + t * t * c[k];
            self.push([f(0), f(1)]);
        }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let (a, b, c, d) = (self.last(), [f64::from(x1), f64::from(y1)], [f64::from(x2), f64::from(y2)], [f64::from(x), f64::from(y)]);
        for i in 1..=6 {
            let t = f64::from(i) / 6.0;
            let u = 1.0 - t;
            let f = |k: usize| u.powi(3) * a[k] + 3.0 * t * u * u * b[k] + 3.0 * t * t * u * c[k] + t.powi(3) * d[k];
            self.push([f(0), f(1)]);
        }
    }
    fn close(&mut self) {
        if let Some(r) = self.rings.last_mut() {
            if r.len() > 1 && r.first() == r.last() {
                r.pop();
            }
        }
    }
}
