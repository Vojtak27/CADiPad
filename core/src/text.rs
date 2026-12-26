//! Písma: náhrada chybějících a převod TrueType znaků na trojúhelníky.

use acadrust::entities::EntityType;
use acadrust::render::GlyphRun;
use acadrust::types::Vector3;
use acadrust::tables::TextStyle;
use acadrust::CadDocument;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// Písma přímo v aplikaci: volně šiřitelná, s českou diakritikou (viz fonts/README.md).
const BUILTIN: &[(&str, &[u8])] = &[
    ("sans", include_bytes!("../fonts/sans.ttf")),
    ("sans-b", include_bytes!("../fonts/sans-b.ttf")),
    ("sans-i", include_bytes!("../fonts/sans-i.ttf")),
    ("sans-bi", include_bytes!("../fonts/sans-bi.ttf")),
    ("narrow", include_bytes!("../fonts/narrow.ttf")),
    ("narrow-b", include_bytes!("../fonts/narrow-b.ttf")),
    ("narrow-i", include_bytes!("../fonts/narrow-i.ttf")),
    ("narrow-bi", include_bytes!("../fonts/narrow-bi.ttf")),
    ("serif", include_bytes!("../fonts/serif.ttf")),
    ("serif-b", include_bytes!("../fonts/serif-b.ttf")),
    ("serif-i", include_bytes!("../fonts/serif-i.ttf")),
    ("serif-bi", include_bytes!("../fonts/serif-bi.ttf")),
    ("mono", include_bytes!("../fonts/mono.ttf")),
    ("mono-b", include_bytes!("../fonts/mono-b.ttf")),
    ("mono-i", include_bytes!("../fonts/mono-i.ttf")),
    ("mono-bi", include_bytes!("../fonts/mono-bi.ttf")),
    ("carlito", include_bytes!("../fonts/carlito.ttf")),
    ("carlito-b", include_bytes!("../fonts/carlito-b.ttf")),
    ("carlito-i", include_bytes!("../fonts/carlito-i.ttf")),
    ("carlito-bi", include_bytes!("../fonts/carlito-bi.ttf")),
    ("caladea", include_bytes!("../fonts/caladea.ttf")),
    ("caladea-b", include_bytes!("../fonts/caladea-b.ttf")),
    ("caladea-i", include_bytes!("../fonts/caladea-i.ttf")),
    ("caladea-bi", include_bytes!("../fonts/caladea-bi.ttf")),
    ("gothic", include_bytes!("../fonts/gothic.ttf")),
    ("gothic-b", include_bytes!("../fonts/gothic-b.ttf")),
    ("gothic-i", include_bytes!("../fonts/gothic-i.ttf")),
    ("gothic-bi", include_bytes!("../fonts/gothic-bi.ttf")),
    ("wide", include_bytes!("../fonts/wide.ttf")),
    ("wide-b", include_bytes!("../fonts/wide-b.ttf")),
    ("iso", include_bytes!("../fonts/iso.ttf")),
    ("iso-i", include_bytes!("../fonts/iso-i.ttf")),
];

fn builtin_name(key: &str) -> String {
    format!("cadipad-{key}.ttf")
}

/// Vestavěná písma, která styly ve výkresu po náhradě opravdu používají.
pub fn builtin_fonts(doc: &CadDocument) -> Vec<(String, Vec<u8>)> {
    BUILTIN
        .iter()
        .filter(|(k, _)| *k == "sans" || doc.text_styles.iter().any(|s| s.font_file == builtin_name(k)))
        .map(|(k, b)| (builtin_name(k), cap_height_font(b.to_vec())))
        .collect()
}

pub fn outline(text: &str) -> Vec<f32> {
    let files = vec![(builtin_name("sans"), Arc::<[u8]>::from(cap_height_font(BUILTIN[0].1.to_vec())))];
    Faces::new(&files).plain(text)
}

/// Nejbližší vestavěné písmo podle souboru, rodiny a názvu stylu.
fn closest(file: &str, family: &str, truetype: bool) -> &'static str {
    let f = stem(file);
    let all = format!("{f} {}", family.to_lowercase());
    let any = |list: &[&str]| list.iter().any(|x| all.contains(x));
    let family = if any(&["narrow", "arialn", "condensed", "helvetica-n"]) {
        "narrow"
    } else if any(&["isocp", "isoct", "iso3098", "gost", "txt", "simplex", "romans", "osifont", "technic", "bold.shx"]) && !f.contains("monotxt") {
        "iso"
    } else if any(&["gothic", "avant", "futura", "gothicb"]) {
        "gothic"
    } else if any(&["calibri", "carlito", "segoe", "open sans", "opensans"]) {
        "carlito"
    } else if any(&["cambria", "caladea"]) {
        "caladea"
    } else if any(&["verdana", "tahoma", "dejavu", "trebuc"]) {
        "wide"
    } else if any(&["courier", "cour", "mono", "consola"]) {
        "mono"
    } else if any(&["times", "roman", "georgia", "garamond", "serif", "italic", "book"]) && !any(&["sans"]) {
        "serif"
    } else if truetype || any(&["arial", "helvet", "swiss"]) {
        "sans"
    } else {
        "iso"
    };
    let tail = f.strip_prefix("arialn").or_else(|| f.strip_prefix("arial")).or_else(|| f.strip_prefix("times")).or_else(|| f.strip_prefix("calibri")).or_else(|| f.strip_prefix("gothic")).or_else(|| f.strip_prefix("cour")).unwrap_or("");
    let bold = all.contains("bold") || matches!(tail, "b" | "bd" | "bi" | "z");
    let italic = all.contains("italic") || all.contains("oblique") || matches!(tail, "i" | "bi" | "z");
    let want = match (bold, italic) {
        (true, true) => format!("{family}-bi"),
        (true, false) => format!("{family}-b"),
        (false, true) => format!("{family}-i"),
        _ => family.to_string(),
    };
    BUILTIN.iter().map(|(k, _)| *k).find(|k| *k == want).or_else(|| BUILTIN.iter().map(|(k, _)| *k).find(|k| *k == family)).unwrap_or("sans")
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
        let truetype = !style.true_type_font.is_empty() || wanted.to_lowercase().ends_with(".ttf") || wanted.to_lowercase().ends_with(".otf");
        if used.contains(&style.name.to_lowercase()) && !wanted.is_empty() && !missing.contains(&wanted) {
            missing.push(wanted);
        }
        style.font_file = builtin_name(closest(&style.font_file, &style.true_type_font, truetype));
        style.true_type_font.clear();
        style.big_font_file.clear();
    }
    // Odstavcový text může měnit písmo uvnitř (\\fCentury Gothic|b1…); jméno písma pak slouží jako styl.
    let mut inline: HashMap<String, (usize, usize)> = HashMap::new();
    for e in doc.entities() {
        let value = match e {
            EntityType::MText(t) => &t.value,
            EntityType::MultiLeader(m) => &m.context.text_string,
            _ => continue,
        };
        for part in value.split("\\f").skip(1).chain(value.split("\\F").skip(1)) {
            let Some((spec, _)) = part.split_once(';') else { continue };
            let name = spec.split('|').next().unwrap_or("").trim().to_string();
            if !name.is_empty() {
                let n = inline.entry(name).or_default();
                n.0 += 1;
                n.1 += usize::from(spec.contains("|b1"));
            }
        }
    }
    for (name, (all, bold)) in inline {
        if doc.text_styles.get(&name).is_some() {
            continue;
        }
        let mut style = TextStyle::new(&name);
        let user = own.iter().find(|(o, _)| !is_plot_style(o) && stem(o) == stem(&name));
        style.font_file = match user {
            Some((file, _)) => file.clone(),
            None => builtin_name(closest(&name, if bold * 2 > all { "bold" } else { "" }, !name.to_lowercase().ends_with(".shx"))),
        };
        let _ = doc.text_styles.add(style);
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
        // Znak, který písmo nemá, se vezme z bezpatkového.
        let own = self.faces.get(font)?;
        let face = if own.glyph_index(ch).is_some() { own } else { self.faces.get("cadipad-sans.ttf").filter(|f| f.glyph_index(ch).is_some()).unwrap_or(own) };
        let em = f64::from(face.units_per_em());
        let id = face.glyph_index(ch).unwrap_or_default();
        let mut outline = Outline::default();
        face.outline_glyph(id, &mut outline);
        let advance = f64::from(face.glyph_hor_advance(id).unwrap_or(0)) / em;
        let glyph = Arc::new((outline.triangles(em), advance));
        self.glyphs.insert(key, glyph.clone());
        Some(glyph)
    }

    /// Řádek textu výšky 1 od počátku, vestavěným písmem.
    pub fn plain(&mut self, text: &str) -> Vec<f32> {
        let (mut pen, mut out) = (0.0, Vec::new());
        for ch in text.chars() {
            let Some(g) = self.glyph("cadipad-sans.ttf", ch) else { continue };
            out.extend(g.0.iter().flat_map(|p| [(pen + p[0]) as f32, p[1] as f32]));
            pen += g.1;
        }
        out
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
