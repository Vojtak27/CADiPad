//! Papírový list: rozměr papíru, výřezy a tiskové styly (CTB).

use acadrust::entities::EntityType;
use acadrust::objects::{KnownXRecordKind, Layout, ObjectType, XRecordValue};
use acadrust::plot_style::PlotStyleTable;
use acadrust::types::{Color, Handle, LineWeight, Transparency, Vector3};
use acadrust::CadDocument;
use serde_json::{json, Value as Json};
use std::collections::HashMap;

pub struct Page {
    /// Papír v jednotkách listu; `None`, když ho výkres neuvádí.
    rect: Option<[f64; 4]>,
    size_mm: [f64; 2],
    units_per_mm: f64,
    pub plot_style: String,
    /// Střed, šířka, výška a měřítko (jednotky listu na jednotku modelu).
    pub viewports: Vec<[f64; 5]>,
    pub handles: Vec<Handle>,
    pub block: Handle,
}

impl Page {
    pub fn json(&self, o: Vector3, changed: &HashMap<Handle, HashMap<String, Override>>) -> Json {
        json!({
            "rect": self.rect.map(|r| [r[0] - o.x, r[1] - o.y, r[2] - o.x, r[3] - o.y]),
            "sizeMm": self.size_mm, "unitsPerMm": self.units_per_mm, "plotStyle": self.plot_style,
            "overrides": self.handles.iter().map(|h| changed.get(h).map(|set| {
                set.iter().map(|(name, o)| (name.clone(), json!({
                    "linetype": o.linetype, "color": o.color.map(crate::hex),
                    "lineweight": o.weight.and_then(|w| match w { LineWeight::Value(v) => Some(f64::from(v) / 100.0), _ => None }),
                }))).collect::<serde_json::Map<_, _>>()
            })).collect::<Vec<_>>(),
            "viewports": self.viewports.iter().map(|v| [v[0] - o.x, v[1] - o.y, v[2], v[3], v[4]]).collect::<Vec<_>>(),
        })
    }
}

fn layout<'a>(doc: &'a CadDocument, name: &str) -> Option<&'a Layout> {
    doc.objects.values().find_map(|o| match o {
        ObjectType::Layout(l) if l.name.eq_ignore_ascii_case(name) => Some(&**l),
        _ => None,
    })
}

pub fn page(doc: &CadDocument, name: &str) -> Option<Page> {
    let l = layout(doc, name)?;
    let turned = l.plot_rotation.rem_euclid(2) == 1;
    let size = if turned { [l.paper_height, l.paper_width] } else { [l.paper_width, l.paper_height] };
    let per_unit = if l.plot_paper_units == 0 { 25.4 } else { 1.0 };
    let (num, den) = (l.plot_scale_numerator, l.plot_scale_denominator);
    let mut upm = if num > 0.0 && den > 0.0 { den / num / per_unit } else { 1.0 };
    let window = [l.plot_window_min_x, l.plot_window_min_y, l.plot_window_max_x, l.plot_window_max_y];
    let (ww, wh) = (window[2] - window[0], window[3] - window[1]);
    let known = size[0] > 1.0 && size[1] > 1.0;
    let rect = if l.plot_type == 4 && ww > 1e-6 && wh > 1e-6 {
        if known {
            if l.plot_scale_type == 0 {
                upm = (ww / size[0]).max(wh / size[1]);
            }
            // Tištěné okno leží na papíře; posun okna od kraje výkres uvádí různě, proto na střed.
            let (w, h) = ((size[0] * upm).max(ww), (size[1] * upm).max(wh));
            let (cx, cy) = ((window[0] + window[2]) / 2.0, (window[1] + window[3]) / 2.0);
            Some([cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0])
        } else {
            Some(window)
        }
    } else if known {
        let (w, h) = (size[0] * upm, size[1] * upm);
        let (a, b) = (l.min_limits, l.max_limits);
        let close = |x: f64, y: f64| (x - y).abs() < 0.02 * y.abs();
        let (x, y) = if close(b.0 - a.0, w) && close(b.1 - a.1, h) {
            a
        } else {
            let m = match l.plot_rotation.rem_euclid(4) {
                1 => (l.plot_margin_top, l.plot_margin_left),
                2 => (l.plot_margin_right, l.plot_margin_top),
                3 => (l.plot_margin_bottom, l.plot_margin_right),
                _ => (l.plot_margin_left, l.plot_margin_bottom),
            };
            (-(m.0 + l.plot_origin_x) * upm, -(m.1 + l.plot_origin_y) * upm)
        };
        Some([x, y, x + w, y + h])
    } else {
        None
    };
    let block = doc.block_records.iter().find(|r| r.handle == l.block_record).map(|r| r.name.clone());
    let (viewports, handles) = block
        .iter()
        .flat_map(|b| doc.entities_in_block(b))
        .filter_map(|e| match e {
            EntityType::Viewport(v) if v.id != 1 && v.view_height.abs() > 1e-9 => {
                Some(([v.center.x, v.center.y, v.width, v.height, v.height / v.view_height], v.common.handle))
            }
            _ => None,
        })
        .unzip();
    Some(Page { handles, block: l.block_record, rect, size_mm: size, units_per_mm: upm, plot_style: l.plot_style_sheet.clone(), viewports })
}

/// Vlastnosti hladiny platné jen v jednom výřezu.
#[derive(Default, Clone)]
pub struct Override {
    linetype: Option<String>,
    color: Option<Color>,
    weight: Option<LineWeight>,
    transparency: Option<Transparency>,
}

/// Přepisy hladin podle výřezu: výřez -> (hladina, přepis).
pub fn overrides(doc: &CadDocument) -> HashMap<Handle, HashMap<String, Override>> {
    let mut out: HashMap<Handle, HashMap<String, Override>> = HashMap::new();
    for layer in doc.layers.iter() {
        let kinds = [
            KnownXRecordKind::LayerViewportLinetypeOverride,
            KnownXRecordKind::LayerViewportColorOverride,
            KnownXRecordKind::LayerViewportLineweightOverride,
            KnownXRecordKind::LayerViewportAlphaOverride,
        ];
        for kind in kinds {
            for (viewport, value) in doc.layer_viewport_overrides(layer.handle, kind) {
                let mut o = Override::default();
                match (kind, value) {
                    (KnownXRecordKind::LayerViewportLinetypeOverride, XRecordValue::Handle(h)) => {
                        o.linetype = doc.line_types.iter().find(|l| l.handle == h).map(|l| l.name.clone());
                    }
                    (KnownXRecordKind::LayerViewportColorOverride, XRecordValue::Int32(v)) => o.color = packed_color(v),
                    (KnownXRecordKind::LayerViewportLineweightOverride, XRecordValue::Int32(v)) => {
                        o.weight = i16::try_from(v).ok().map(LineWeight::from_value);
                    }
                    (KnownXRecordKind::LayerViewportAlphaOverride, XRecordValue::Int32(v)) => {
                        o.transparency = Some(Transparency::from_alpha_value(v as u32));
                    }
                    _ => {}
                }
                let slot = out.entry(viewport).or_default().entry(layer.name.clone()).or_default();
                slot.linetype = o.linetype.or(slot.linetype.take());
                slot.color = o.color.or(slot.color.take());
                slot.weight = o.weight.or(slot.weight.take());
                slot.transparency = o.transparency.or(slot.transparency.take());
            }
        }
    }
    out
}

/// Barva s druhem v horním bajtu: C3 je index ACI, C2 (nebo 0) RGB.
fn packed_color(v: i32) -> Option<Color> {
    match (v as u32) >> 24 {
        0xC3 => Some(Color::from_index((v & 0xFF) as i16)),
        0xC2 | 0 => Some(Color::from_true_color_value(v)),
        _ => None,
    }
}

pub fn apply_overrides(doc: &mut CadDocument, set: &HashMap<String, Override>, pens: &Pens) {
    for l in doc.layers.iter_mut() {
        let Some(o) = set.get(&l.name) else { continue };
        if let Some(t) = &o.linetype {
            l.line_type.clone_from(t);
        }
        if let Some(w) = o.weight {
            l.line_weight = w;
        }
        if let Some(t) = o.transparency {
            l.transparency = t;
        }
        if let Some(c) = o.color {
            let (color, weight) = pens.pen(c);
            l.color = color.unwrap_or(c);
            if let Some(w) = weight {
                l.line_weight = w;
            }
        }
    }
}

/// MSLTSCALE: v modelu se typy čar násobí měřítkem popisků (CANNOSCALE).
pub fn model_linetype_factor(doc: &CadDocument) -> f64 {
    let handle = doc.objects.values().find_map(|o| match o {
        ObjectType::Dictionary(d) => d.entries.iter().find(|(k, _)| k.eq_ignore_ascii_case("MSLTSCALE")).map(|(_, h)| *h),
        _ => None,
    });
    let on = match handle.and_then(|h| doc.objects.get(&h)) {
        Some(ObjectType::DictionaryVariable(v)) => v.value.trim() != "0",
        _ => true, // výchozí hodnota se do výkresu nezapisuje
    };
    let value = doc.header.annotation_scale_value;
    if on && value.is_finite() && value > 0.0 {
        1.0 / value
    } else {
        1.0
    }
}

pub fn has_marks(doc: &CadDocument) -> bool {
    doc.line_types.iter().any(|t| t.elements.iter().any(|e| e.complex.is_some()))
}

/// Velikost značek a písmen v typech čar; délky čárek se nemění.
pub fn scale_marks(doc: &mut CadDocument, k: f64) {
    for t in doc.line_types.iter_mut() {
        for c in t.elements.iter_mut().filter_map(|e| e.complex.as_mut()) {
            c.scale *= k;
        }
    }
}

/// V listu nechá jen vybrané prvky.
pub fn keep_only(doc: &mut CadDocument, block: Handle, keep: impl Fn(Handle) -> bool) {
    if let Some(r) = doc.block_records.iter_mut().find(|r| r.handle == block) {
        r.entity_handles.retain(|h| keep(*h));
    }
}

/// Tiskový styl převedený na barvy a tloušťky.
#[derive(Default)]
pub struct Pens {
    table: Option<PlotStyleTable>,
    mono: bool,
    active: bool,
}

impl Pens {
    /// Druhá hodnota je název stylu, který výkres chce a uživatel ho nemá.
    pub fn new(wanted: &str, mode: &str, files: &[(String, Vec<u8>)]) -> (Self, Option<String>) {
        let short = |n: &str| n.rsplit(['/', '\\']).next().unwrap_or(n).to_lowercase();
        let name = short(wanted);
        let own = files
            .iter()
            .find(|(n, _)| !name.is_empty() && short(n) == name)
            .and_then(|(n, b)| PlotStyleTable::from_bytes(n.as_str(), b).ok())
            .filter(|t| !t.is_stb);
        match mode {
            "color" => (Self::default(), None),
            "mono" => (Self { table: own, mono: true, active: true }, None),
            _ if own.is_some() => (Self { table: own, mono: false, active: true }, None),
            _ if name == "monochrome.ctb" => (Self { table: None, mono: true, active: true }, None),
            _ if name.is_empty() || name == "acad.ctb" || name == "none" => (Self::default(), None),
            _ => (Self::default(), Some(wanted.to_string())),
        }
    }

    fn pen(&self, color: Color) -> (Option<Color>, Option<LineWeight>) {
        let (table, mono) = (self.table.as_ref(), self.mono);
        if !self.active {
            return (None, None);
        }
        let Some(aci) = color.index().and_then(|i| u8::try_from(i).ok()) else {
            let black = mono && color.true_color_rgb().is_some();
            return (black.then_some(Color::Rgb { r: 0, g: 0, b: 0 }), None);
        };
        let base = if mono { Some([0.0; 3]) } else { table.and_then(|t| t.resolve_color(aci)) };
        let screen = table.map_or(1.0, |t| t.resolve_screening(aci));
        let base = base.or_else(|| {
            (screen < 1.0).then(|| color.rgb().map_or([0.0; 3], |(r, g, b)| if aci == 7 { [0.0; 3] } else { [r, g, b].map(|c| f32::from(c) / 255.0) }))
        });
        let color = base.map(|c| {
            let [r, g, b] = c.map(|c| ((1.0 - (1.0 - c) * screen) * 255.0).round() as u8);
            Color::Rgb { r, g, b }
        });
        let weight = table.and_then(|t| t.resolve_lineweight(aci)).map(|mm| LineWeight::Value((mm * 100.0).round() as i16));
        (color, weight)
    }
}

/// Přebarví výkres podle tiskového stylu.
pub fn apply_plot_style(doc: &mut CadDocument, pens: &Pens) {
    if !pens.active {
        return;
    }
    let mut layer_pen: HashMap<String, Option<LineWeight>> = HashMap::new();
    for l in doc.layers.iter_mut() {
        let (color, weight) = pens.pen(l.color);
        if let Some(c) = color {
            l.color = c;
        }
        if let Some(w) = weight {
            l.line_weight = w;
        }
        layer_pen.insert(l.name.to_lowercase(), weight);
    }
    for e in doc.entities_mut() {
        let c = e.common_mut();
        if matches!(c.color, Color::ByLayer) {
            // Tisková tloušťka patří k barvě a přebíjí tloušťku prvku.
            if layer_pen.get(&c.layer.to_lowercase()).is_some_and(Option::is_some) {
                c.line_weight = LineWeight::ByLayer;
            }
            continue;
        }
        let (color, weight) = pens.pen(c.color);
        if let Some(x) = color {
            c.color = x;
        }
        if let Some(w) = weight {
            c.line_weight = w;
        }
    }
}
