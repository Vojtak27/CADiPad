//! Jádro CADiPad: přečte DWG/DXF, připraví geometrii pro WebGL a odpovídá na
//! dotazy na vlastnosti prvků. Nic neposílá ani neukládá.

pub mod bim;
mod edit;
mod geom;
mod import;
mod mtext;
mod query;
mod sheet;
mod text;

use acadrust::entities::EntityType;
use acadrust::objects::ObjectType;
use acadrust::render::{
    compile, CompileOptions, Curve, DisplaySpace, DrawPath, Scene, StandardVisualStyle, VisualStyleRequest, VERTEX_BUDGET_EXCEEDED,
};
use acadrust::types::{Color, Handle, LineWeight, Vector3};
use acadrust::xdata::XDataValue;
use acadrust::{CadDocument, DwgReader, DxfReader};
use serde_json::{json, Map, Value as Json};
use std::collections::{BTreeMap, HashMap};
use std::io::Cursor;
use wasm_bindgen::prelude::*;

const FLAG_ACI7: u8 = 1;
const FLAG_LIT: u8 = 2;
const FLAG_BACKGROUND: u8 = 4;
const MAX_VERTICES: usize = 24_000_000;

#[wasm_bindgen]
#[derive(Default)]
pub struct Cad {
    doc: Option<CadDocument>,
    source: Option<CadDocument>,
    fonts: Vec<(String, Vec<u8>)>,
    xrefs: Vec<(String, Vec<u8>)>,
    bim: HashMap<u64, bim::BimData>,
    ids: Vec<Handle>,
    layer_names: Vec<String>,
    origin: Vector3,
    fills: Vec<u8>,
    texts: Vec<u8>,
    lines: Vec<u8>,
    past: Vec<CadDocument>,
    future: Vec<CadDocument>,
}

#[wasm_bindgen]
impl Cad {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        #[cfg(target_arch = "wasm32")]
        console_error_panic_hook::set_once();
        Self::default()
    }

    /// Písmo uložené jen v zařízení uživatele (SHX, SHP nebo TTF).
    pub fn add_font(&mut self, name: String, bytes: Vec<u8>) {
        let bytes = if is_ttf(&bytes) { text::cap_height_font(bytes) } else { bytes };
        self.fonts.push((name, bytes));
    }

    pub fn clear_fonts(&mut self) {
        self.fonts.clear();
    }

    pub fn add_xref(&mut self, name: String, bytes: Vec<u8>) {
        self.xrefs.retain(|(n, _)| !n.eq_ignore_ascii_case(&name));
        self.xrefs.push((name, bytes));
    }

    pub fn open(&mut self, bytes: Vec<u8>) -> Result<String, JsError> {
        self.doc = None;
        self.bim.clear();
        self.xrefs.clear();
        self.past.clear();
        self.future.clear();
        self.release();
        self.source = None;
        let doc = read(bytes).map_err(|e| JsError::new(&e))?;
        for object in doc.objects.values() {
            if let ObjectType::Unknown { type_name, handle, raw_dwg_data: Some(raw), .. } = object {
                if type_name.starts_with("BimDb") {
                    if let Some(data) = bim::parse(raw) {
                        self.bim.insert(handle.value(), data);
                    }
                }
            }
        }
        self.doc = Some(doc);
        Ok(self.summary().to_string())
    }

    /// Připraví geometrii modelu (`""`) nebo pojmenovaného rozvržení.
    /// `plot`: `auto` podle tiskového nastavení listu, `mono` černobíle, `color` barvy výkresu.
    pub fn compile(&mut self, layout: String, plot: String, ltscale: f64) -> Result<String, JsError> {
        let doc = self.doc.as_ref().ok_or_else(|| JsError::new("není otevřený výkres"))?;
        let mut view = doc.clone();
        let missing = text::substitute_fonts(&mut view, &self.fonts);
        let mut font_files: Vec<_> = self.fonts.iter().filter(|(n, _)| !text::is_plot_style(n)).cloned().collect();
        font_files.extend(text::builtin_fonts(&view));
        let model = layout.is_empty();
        if ltscale.is_finite() && ltscale > 0.0 {
            view.header.linetype_scale *= ltscale;
        }
        if model {
            view.header.linetype_scale *= sheet::model_linetype_factor(doc);
        }
        let page = if model { None } else { sheet::page(doc, &layout) };
        let (mut pens, mut missing_plot) = (sheet::Pens::default(), None);
        let changed = if model { HashMap::new() } else { sheet::overrides(doc) };
        if let Some(page) = &page {
            // Na papíře platí tloušťky, i když je ve výkresu jejich zobrazení vypnuté.
            view.header.lineweight_display = true;
            let (p, missing) = sheet::Pens::new(&page.plot_style, &plot, &self.fonts);
            sheet::apply_plot_style(&mut view, &p);
            (pens, missing_plot) = (p, missing);
        }
        let mut options = CompileOptions {
            font_files,
            xref_files: self.xrefs.clone(),
            include_hidden_layers: true,
            linetypes: Some(true),
            max_vertices: Some(MAX_VERTICES),
            max_hatch_pattern_lines: Some(20_000),
            skip_non_plot_layers: !model,
            space: if model { DisplaySpace::Model } else { DisplaySpace::Layout(layout) },
            visual_style: if model {
                VisualStyleRequest::Standard(StandardVisualStyle::ShadedWithEdges)
            } else {
                VisualStyleRequest::Standard(StandardVisualStyle::Wireframe2D)
            },
            ..Default::default()
        };
        // Výřez s vlastními hladinami se kreslí zvlášť z výkresu s přepsanými hladinami.
        let render = |view: &CadDocument, options: &CompileOptions| -> Scene {
            let Some(page) = &page else { return compile(view, options) };
            // Knihovna násobí značky v typech čar měřítkem výřezu podruhé, proto se jim předem vydělí.
            let marks = sheet::has_marks(view);
            let mut groups: Vec<(f64, Option<Handle>, Vec<Handle>)> = Vec::new();
            for (h, v) in page.handles.iter().zip(&page.viewports) {
                let scale = if marks { v[4].abs() } else { 1.0 };
                let own = changed.contains_key(h).then_some(*h);
                if own.is_none() && (scale - 1.0).abs() < 1e-9 {
                    continue;
                }
                match groups.iter_mut().find(|g| own.is_none() && g.1.is_none() && (g.0 / scale - 1.0).abs() < 1e-9) {
                    Some(g) => g.2.push(*h),
                    None => groups.push((scale, own, vec![*h])),
                }
            }
            if groups.is_empty() {
                return compile(view, options);
            }
            let mut base = view.clone();
            sheet::keep_only(&mut base, page.block, |h| !groups.iter().any(|g| g.2.contains(&h)));
            let mut out = compile(&base, options);
            drop(base);
            for (scale, own, handles) in groups.iter().rev() {
                let mut one = view.clone();
                sheet::keep_only(&mut one, page.block, |h| handles.contains(&h));
                sheet::scale_marks(&mut one, 1.0 / scale);
                if let Some(h) = own {
                    sheet::apply_overrides(&mut one, &changed[h], &pens);
                }
                out = stack(compile(&one, options), out);
            }
            out
        };
        let mut scene = render(&view, &options);
        let truncated = |s: &Scene| s.skipped.iter().any(|x| x.reason == VERTEX_BUDGET_EXCEEDED);
        let mut simplified = false;
        if truncated(&scene) {
            // Příliš mnoho čárek: raději celý výkres plnými čarami než jeho část.
            options.linetypes = Some(false);
            scene = render(&view, &options);
            simplified = true;
        }
        drop(view);
        let cut = truncated(&scene);
        let mut info = self.pack(&scene);
        let mut skipped: BTreeMap<String, usize> = BTreeMap::new();
        for s in &scene.skipped {
            *skipped.entry(format!("{}: {}", s.kind, s.reason)).or_default() += 1;
        }
        let mut fonts: Vec<String> = missing;
        for f in &scene.missing_fonts {
            if !fonts.iter().any(|x| x.eq_ignore_ascii_case(f)) {
                fonts.push(f.clone());
            }
        }
        info["missingFonts"] = json!(fonts);
        info["missingPlotStyle"] = json!(missing_plot);
        info["sheet"] = page.map_or(Json::Null, |p| p.json(self.origin, &changed));
        info["skipped"] = json!(skipped);
        info["fallbacks"] = json!(scene.fallback_kinds());
        info["pictures"] = json!(scene.pictures.len());
        info["simplifiedLinetypes"] = json!(simplified);
        info["truncated"] = json!(cut);
        Ok(info.to_string())
    }

    pub fn take_fills(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.fills)
    }
    pub fn take_texts(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.texts)
    }
    pub fn take_lines(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.lines)
    }

    /// Texty zobrazených prvků: `[[číslo, text], …]`, blok má víc řádků.
    pub fn texts(&self) -> String {
        let mut out: Vec<Json> = Vec::new();
        if let Some(doc) = &self.doc {
            for (id, entity) in self.ids.iter().enumerate().filter_map(|(i, h)| Some((i, doc.get_entity(*h)?))) {
                match entity {
                    EntityType::Text(e) => out.push(json!([id, e.value])),
                    EntityType::MText(e) => {
                        let plain = acadrust::entities::mtext_format::parse_mtext(&e.value, true).to_plain_text();
                        out.push(json!([id, plain]));
                    }
                    EntityType::Insert(e) => {
                        out.extend(e.attributes.iter().filter(|a| !a.value.is_empty()).map(|a| json!([id, a.value])));
                    }
                    _ => {}
                }
            }
        }
        json!(out).to_string()
    }

    /// Trojúhelníky řádku textu výšky 1, pro poznámky v PDF.
    pub fn outline(&self, value: &str) -> Vec<f32> {
        text::outline(value)
    }

    /// BIM vlastnosti všech zobrazených prvků: `[[číslo, handle, hladina, {klíč: hodnota}], …]`.
    pub fn bim_table(&self) -> String {
        let mut out: Vec<Json> = Vec::new();
        if let Some(doc) = &self.doc {
            for (id, entity) in self.ids.iter().enumerate().filter_map(|(i, h)| Some((i, doc.get_entity(*h)?))) {
                if let Some(b) = self.bim_of(entity) {
                    let props: Map<String, Json> = b.props.iter().map(|(k, v)| (k.clone(), bim_json(v))).collect();
                    out.push(json!([id, format!("{:X}", entity.common().handle.value()), entity.common().layer, props]));
                }
            }
        }
        json!(out).to_string()
    }

    /// Vlastnosti prvku podle čísla z geometrie.
    pub fn info(&self, id: u32) -> String {
        let (Some(doc), Some(&handle)) = (self.doc.as_ref(), self.ids.get(id as usize)) else {
            return "null".into();
        };
        match doc.get_entity(handle) {
            Some(entity) => self.entity_info(doc, entity).to_string(),
            None => json!({ "handle": format!("{:X}", handle.value()), "kind": "?" }).to_string(),
        }
    }
}

impl Cad {
    fn release(&mut self) {
        self.ids = Vec::new();
        self.fills = Vec::new();
        self.texts = Vec::new();
        self.lines = Vec::new();
    }

    pub(crate) fn bim_of(&self, entity: &EntityType) -> Option<&bim::BimData> {
        entity.common().reactors.iter().find_map(|h| self.bim.get(&h.value()))
    }

    pub(crate) fn summary(&self) -> Json {
        let doc = self.doc.as_ref().unwrap();
        #[derive(Default)]
        struct Sum {
            count: usize,
            length: f64,
            measured: usize,
            bim: usize,
        }
        let mut sums: HashMap<&str, Sum> = HashMap::new();
        let (mut solids, mut with_bim, mut incomplete) = (0, 0, 0);
        for entity in doc.model_space_entities() {
            let s = sums.entry(entity.common().layer.as_str()).or_default();
            s.count += 1;
            let data = self.bim_of(entity);
            if let Some(l) = length(entity).or_else(|| data.and_then(bim_length)) {
                s.length += l;
                s.measured += 1;
            }
            solids += usize::from(is_body(entity));
            if let Some(data) = data {
                s.bim += 1;
                with_bim += 1;
                incomplete += usize::from(!data.complete);
            }
        }
        let layers: Vec<Json> = doc
            .layers
            .iter()
            .map(|l| {
                let s = sums.get(l.name.as_str());
                json!({
                    "name": l.name, "color": hex(l.color), "on": l.is_visible(), "linetype": l.line_type, "locked": l.flags.locked,
                    "count": s.map_or(0, |s| s.count), "length": s.map_or(0.0, |s| s.length),
                    "measured": s.map_or(0, |s| s.measured), "bim": s.map_or(0, |s| s.bim),
                })
            })
            .collect();
        let mut layouts: Vec<(i16, String)> = doc
            .objects
            .values()
            .filter_map(|o| match o {
                ObjectType::Layout(l) if !l.name.eq_ignore_ascii_case("model") => Some((l.tab_order, l.name.clone())),
                _ => None,
            })
            .collect();
        layouts.sort();
        json!({
            "layers": layers,
            "layouts": layouts.into_iter().map(|l| l.1).collect::<Vec<_>>(),
            "solids": solids, "bim": with_bim, "bimIncomplete": incomplete,
            "units": doc.header.insertion_units,
            "ltscale": doc.header.linetype_scale, "modelFactor": sheet::model_linetype_factor(doc), "annotationScale": doc.header.current_annotation_scale, "psltscale": doc.header.paper_space_linetype_scaling,
        })
    }

    fn entity_info(&self, doc: &CadDocument, entity: &EntityType) -> Json {
        let c = entity.common();
        let debug = format!("{entity:?}");
        let kind = debug.split(['(', ' ']).next().unwrap_or("?");
        let mut geo: Vec<Json> = Vec::new();
        let mut row = |name: &str, value: Json| geo.push(json!([name, value]));
        if let Some(l) = length(entity) {
            row("Délka", json!(l));
        }
        if let Some((a, b, flat)) = ends(entity) {
            row("Výška začátku", json!(a.z));
            row("Výška konce", json!(b.z));
            // Bez rozdílu výšek jde nejspíš o 2D kresbu; nulový sklon by mátl.
            if flat > 1e-9 && (a.z - b.z).abs() > 1e-9 {
                row("Půdorysná délka", json!(flat));
                row("Sklon [‰]", json!((b.z - a.z) / flat * 1000.0));
            }
        }
        let mut attributes: Vec<Json> = Vec::new();
        match entity {
            EntityType::Circle(e) => row("Poloměr", json!(e.radius)),
            EntityType::Arc(e) => row("Poloměr", json!(e.radius)),
            EntityType::Text(e) => {
                row("Text", json!(e.value));
                row("Výška textu", json!(e.height));
            }
            EntityType::MText(e) => {
                let plain = acadrust::entities::mtext_format::parse_mtext(&e.value, true).to_plain_text();
                row("Text", json!(plain));
                row("Výška textu", json!(e.height));
            }
            EntityType::Insert(e) => {
                row("Blok", json!(e.block_name));
                row("Výška vložení", json!(e.insert_point.z));
                attributes = e.attributes.iter().map(|a| json!([a.tag, a.value])).collect();
            }
            EntityType::Hatch(e) => {
                if let Some(a) = e.area() {
                    row("Plocha", json!(a));
                }
            }
            EntityType::Dimension(e) => row("Naměřeno", json!(e.base().actual_measurement)),
            _ => {}
        }
        if let Some(a) = closed_area(entity) {
            row("Plocha", json!(a));
        }
        let layer = doc.layers.iter().find(|l| l.name.eq_ignore_ascii_case(&c.layer));
        let bim = self.bim_of(entity).map(|b| {
            let props: Vec<Json> = b.props.iter().map(|(k, v)| json!([k, bim_json(v)])).collect();
            json!({ "class": b.class, "complete": b.complete, "props": props })
        });
        let mut xdata = Map::new();
        for r in c.extended_data.records() {
            let values: Vec<Json> = r
                .values
                .iter()
                .filter_map(|v| match v {
                    XDataValue::String(s) | XDataValue::LayerName(s) => Some(json!(s)),
                    XDataValue::Real(x) | XDataValue::Distance(x) | XDataValue::ScaleFactor(x) => Some(json!(x)),
                    XDataValue::Integer16(x) => Some(json!(x)),
                    XDataValue::Integer32(x) => Some(json!(x)),
                    _ => None,
                })
                .collect();
            if !values.is_empty() {
                xdata.insert(r.application_name.clone(), json!(values));
            }
        }
        json!({
            "handle": format!("{:X}", c.handle.value()), "kind": kind, "body": is_body(entity),
            "layer": c.layer,
            "color": match c.color { Color::ByLayer => json!(null), other => json!(hex(other)) },
            "layerColor": layer.map(|l| hex(l.color)),
            "linetype": if c.linetype.is_empty() { "ByLayer" } else { c.linetype.as_str() },
            "layerLinetype": layer.map(|l| l.line_type.as_str()),
            "lineweight": match c.line_weight { LineWeight::Value(v) => json!(f64::from(v) / 100.0), _ => json!(null) },
            "geometry": geo, "attributes": attributes, "bim": bim, "xdata": xdata,
        })
    }

    fn pack(&mut self, scene: &Scene) -> Json {
        self.release();
        // Bázový bod blízko kresby: S-JTSK má řád milionů a WebGL jen 32bitová čísla.
        let mut xs: Vec<f64> = Vec::new();
        let mut ys: Vec<f64> = Vec::new();
        let mut zs: Vec<f64> = Vec::new();
        let total: usize = scene.strokes.len() + scene.fills.len() + scene.glyphs.len();
        let step = total / 20_000 + 1;
        let probes = (scene.strokes.iter().filter(|s| s.path != DrawPath::Infinite).flat_map(|s| s.points.first().into_iter().chain(s.points.last())))
            .chain(scene.fills.iter().filter_map(|f| f.triangles.first()))
            .chain(scene.glyphs.iter().map(|g| &g.anchor));
        for p in probes.step_by(step).filter(|p| finite(p)) {
            xs.push(p.x);
            ys.push(p.y);
            zs.push(p.z);
        }
        let quantiles = |v: &mut Vec<f64>| {
            v.sort_by(f64::total_cmp);
            let at = |q: f64| v.get(((v.len() as f64 - 1.0) * q).max(0.0) as usize).copied().unwrap_or(0.0);
            // Odlehlé prvky se dají poznat jen z většího počtu bodů.
            let tail = if v.len() < 400 { 0.0 } else { 0.005 };
            [at(tail), at(0.5), at(1.0 - tail)]
        };
        let (qx, qy, qz) = (quantiles(&mut xs), quantiles(&mut ys), quantiles(&mut zs));
        let origin = Vector3::new(qx[1].round(), qy[1].round(), qz[1].round());
        self.origin = origin;
        let mut p = Packer { origin, ids: Vec::new(), id_of: HashMap::new(), layers: Vec::new(), layer_of: HashMap::new(), min: [f32::MAX; 3], max: [f32::MIN; 3] };

        let mut fills: Vec<&acadrust::render::Fill> = scene.fills.iter().collect();
        fills.sort_by_key(|f| f.order);
        for f in fills {
            let id = p.id(f.source.selection_handle());
            let layer = p.layer(&f.style.layer);
            // Šrafy a masky mají normály taky, ale stínovat se nesmí; stínují se jen tělesa.
            let flat = f.background
                || match self.doc.as_ref().and_then(|d| d.get_entity(f.source.handle)) {
                    Some(e) => !(is_body(e) || matches!(e, EntityType::Face3D(_) | EntityType::PolyfaceMesh(_) | EntityType::PolygonMesh(_) | EntityType::Region(_))),
                    None => f.normals.windows(2).all(|w| w[0] == w[1]),
                };
            let lit = !flat && f.normals.len() == f.triangles.len();
            let flags = u8::from(f.style.aci7 && f.vertex_rgb.is_empty()) * FLAG_ACI7
                | u8::from(lit) * FLAG_LIT
                | u8::from(f.background) * FLAG_BACKGROUND;
            for t in 0..f.triangles.len() / 3 {
                let tri = &f.triangles[t * 3..t * 3 + 3];
                if !tri.iter().all(finite) {
                    continue;
                }
                for k in 0..3 {
                    let i = t * 3 + k;
                    let rgb = f.vertex_rgb.get(i).copied().unwrap_or(f.style.rgb);
                    let n = if lit { f.normals[i] } else { Vector3::ZERO };
                    p.vertex(&mut self.fills, tri[k], rgb, f.style.opacity, n, flags, id, layer, f.order);
                }
            }
        }
        // Na sebe navazující kusy jedné křivky (roh, kde vzor začíná znovu) se spojí bez zářezu.
        let meets = |a: Option<&acadrust::render::Stroke>, b: Option<&acadrust::render::Stroke>| match (a, b) {
            (Some(a), Some(b)) if !a.dot && !b.dot && a.source == b.source => match (a.points.last(), b.points.first()) {
                (Some(p), Some(q)) => (*p - *q).length() < 1e-9,
                _ => false,
            },
            _ => false,
        };
        for (k, s) in scene.strokes.iter().enumerate() {
            let joined = [k > 0 && meets(scene.strokes.get(k - 1), Some(s)), meets(Some(s), scene.strokes.get(k + 1))];
            let id = p.id(s.source.selection_handle());
            let layer = p.layer(&s.style.layer);
            let flags = u8::from(s.style.aci7) * FLAG_ACI7;
            // Tloušťka v desetinách milimetru; vlasová čára je 0.
            let width = if s.style.cosmetic { 0 } else { (s.style.lineweight_mm * 100.0 / 2.0).clamp(0.0, 255.0) as u8 };
            let sampled = smooth(&s.curves);
            let points = if sampled.is_empty() { &s.points } else { &sampled };
            let n = points.len();
            let infinite = s.path == DrawPath::Infinite;
            // Volné konce se kreslí rovně, jinak by tlustá čára zalila mezery typu čáry.
            let round = s.closed && n > 2;
            let mut segment = |a: Vector3, b: Vector3, free: [bool; 2]| {
                if finite(&a) && finite(&b) {
                    p.segment(&mut self.lines, a, b, s.style.rgb, s.style.opacity, flags, width, free, id, layer, s.order, !infinite);
                }
            };
            if n == 1 {
                segment(points[0], points[0], [false; 2]);
            }
            for (i, w) in points.windows(2).enumerate() {
                segment(w[0], w[1], [i == 0 && !round && !s.dot && !joined[0], i + 2 == n && !round && !s.dot && !joined[1]]);
            }
            if s.closed && n > 2 && points[n - 1] != points[0] {
                segment(points[n - 1], points[0], [false; 2]);
            }
        }
        let mut faces = text::Faces::new(&scene.fonts);
        for g in &scene.glyphs {
            let layer_name = self
                .doc
                .as_ref()
                .and_then(|d| d.get_entity(g.source.handle))
                .map(|e| e.common().layer.clone())
                .filter(|l| l != "0")
                .or_else(|| {
                    let top = self.doc.as_ref()?.get_entity(g.source.selection_handle())?;
                    Some(top.common().layer.clone())
                })
                .unwrap_or_else(|| "0".into());
            let id = p.id(g.source.selection_handle());
            let layer = p.layer(&layer_name);
            let flags = u8::from(g.aci7) * FLAG_ACI7;
            for v in faces.triangles(g) {
                p.vertex(&mut self.texts, v, g.rgb, g.opacity, Vector3::ZERO, flags, id, layer, g.order);
            }
        }
        self.ids = p.ids;
        self.layer_names.clone_from(&p.layers);
        let unmarked: Vec<usize> = match &self.doc {
            Some(doc) => self
                .ids
                .iter()
                .enumerate()
                .filter(|(_, h)| doc.get_entity(**h).is_some_and(|e| is_body(e) && self.bim_of(e).is_none()))
                .map(|(i, _)| i)
                .collect(),
            None => Vec::new(),
        };
        let core = |q: [f64; 3], o: f64| [q[0] - o, q[2] - o];
        json!({
            "origin": [origin.x, origin.y, origin.z],
            "min": p.min, "max": p.max,
            "core": [core(qx, origin.x), core(qy, origin.y), core(qz, origin.z)],
            "layers": p.layers, "withoutBim": unmarked, "ids": self.ids.len(),
            "orders": scene.strokes.iter().map(|s| s.order).chain(scene.fills.iter().map(|f| f.order)).chain(scene.glyphs.iter().map(|g| g.order)).max().unwrap_or(1),
        })
    }
}

pub(crate) fn read(bytes: Vec<u8>) -> Result<CadDocument, String> {
    if bytes.starts_with(b"AC10") {
        DwgReader::from_stream(Cursor::new(bytes)).read().map_err(|e| e.to_string())
    } else {
        DxfReader::from_reader(Cursor::new(bytes)).and_then(|r| r.read()).map_err(|e| e.to_string())
    }
}

struct Packer {
    origin: Vector3,
    ids: Vec<Handle>,
    id_of: HashMap<u64, u32>,
    layers: Vec<String>,
    layer_of: HashMap<String, u32>,
    min: [f32; 3],
    max: [f32; 3],
}

impl Packer {
    fn id(&mut self, h: Handle) -> u32 {
        let ids = &mut self.ids;
        *self.id_of.entry(h.value()).or_insert_with(|| {
            ids.push(h);
            ids.len() as u32 - 1
        })
    }
    fn layer(&mut self, name: &str) -> u32 {
        if let Some(&i) = self.layer_of.get(name) {
            return i;
        }
        let i = self.layers.len() as u32;
        self.layers.push(name.into());
        self.layer_of.insert(name.into(), i);
        i
    }
    fn point(&mut self, out: &mut Vec<u8>, v: Vector3, bounds: bool) {
        let v = [(v.x - self.origin.x) as f32, (v.y - self.origin.y) as f32, (v.z - self.origin.z) as f32];
        for i in 0..3 {
            if bounds {
                self.min[i] = self.min[i].min(v[i]);
                self.max[i] = self.max[i].max(v[i]);
            }
            out.extend_from_slice(&v[i].to_le_bytes());
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn vertex(&mut self, out: &mut Vec<u8>, v: Vector3, rgb: [u8; 3], opacity: f32, n: Vector3, flags: u8, id: u32, layer: u32, order: u32) {
        self.point(out, v, true);
        out.extend_from_slice(&[rgb[0], rgb[1], rgb[2], (opacity.clamp(0.0, 1.0) * 255.0) as u8]);
        let q = |x: f64| (x * 127.0).round().clamp(-127.0, 127.0) as i8 as u8;
        out.extend_from_slice(&[q(n.x), q(n.y), q(n.z), flags]);
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&layer.to_le_bytes());
        out.extend_from_slice(&order.to_le_bytes());
    }
    #[allow(clippy::too_many_arguments)]
    fn segment(&mut self, out: &mut Vec<u8>, a: Vector3, b: Vector3, rgb: [u8; 3], opacity: f32, flags: u8, width: u8, free: [bool; 2], id: u32, layer: u32, order: u32, bounds: bool) {
        self.point(out, a, bounds);
        self.point(out, b, bounds);
        out.extend_from_slice(&[rgb[0], rgb[1], rgb[2], (opacity.clamp(0.0, 1.0) * 255.0) as u8]);
        out.extend_from_slice(&[width, u8::from(free[0]) * 255, u8::from(free[1]) * 255, flags]);
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&layer.to_le_bytes());
        out.extend_from_slice(&order.to_le_bytes());
    }
}

/// Oblouky a křivky po krocích nejvýš 5°, ať zůstanou hladké i po přiblížení.
fn smooth(curves: &[Curve]) -> Vec<Vector3> {
    let mut out: Vec<Vector3> = Vec::new();
    let mut push = |p: Vector3| {
        if out.last() != Some(&p) {
            out.push(p);
        }
    };
    for c in curves {
        match c {
            Curve::Line { start, end } => {
                push(*start);
                push(*end);
            }
            Curve::Elliptic { center, u, v, start, sweep } => {
                let n = (sweep.abs() / 5f64.to_radians()).ceil().clamp(1.0, 144.0) as usize;
                for i in 0..=n {
                    let t = start + sweep * i as f64 / n as f64;
                    push(*center + *u * t.cos() + *v * t.sin());
                }
            }
            Curve::Cubic { p0, p1, p2, p3, weights: w } => {
                for i in 0..=12 {
                    let t = f64::from(i) / 12.0;
                    let m = 1.0 - t;
                    let b = [m * m * m * w[0], 3.0 * t * m * m * w[1], 3.0 * t * t * m * w[2], t * t * t * w[3]];
                    let sum: f64 = b.iter().sum();
                    push((*p0 * b[0] + *p1 * b[1] + *p2 * b[2] + *p3 * b[3]) * (1.0 / sum));
                }
            }
        }
    }
    out
}

/// Spojí dvě scény; `top` leží nad `under`.
fn stack(mut under: Scene, top: Scene) -> Scene {
    let last = (under.strokes.iter().map(|s| s.order))
        .chain(under.fills.iter().map(|f| f.order))
        .chain(under.glyphs.iter().map(|g| g.order))
        .max()
        .unwrap_or(0);
    under.strokes.extend(top.strokes.into_iter().map(|mut s| { s.order += last; s }));
    under.fills.extend(top.fills.into_iter().map(|mut f| { f.order += last; f }));
    under.glyphs.extend(top.glyphs.into_iter().map(|mut g| { g.order += last; g }));
    under.pictures.extend(top.pictures);
    under.fallbacks.extend(top.fallbacks);
    under.skipped.extend(top.skipped);
    for f in top.fonts {
        if !under.fonts.iter().any(|(n, _)| *n == f.0) {
            under.fonts.push(f);
        }
    }
    for f in top.missing_fonts {
        if !under.missing_fonts.contains(&f) {
            under.missing_fonts.push(f);
        }
    }
    under
}

fn is_ttf(b: &[u8]) -> bool {
    b.starts_with(&[0, 1, 0, 0]) || b.starts_with(b"OTTO") || b.starts_with(b"true")
}

fn finite(p: &Vector3) -> bool {
    p.x.is_finite() && p.y.is_finite() && p.z.is_finite()
}

pub(crate) fn hex(c: Color) -> String {
    let (r, g, b) = c.rgb().unwrap_or((255, 255, 255));
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub(crate) fn is_body(e: &EntityType) -> bool {
    matches!(e, EntityType::Solid3D(_) | EntityType::Body(_) | EntityType::Surface(_) | EntityType::Mesh(_))
}

fn bim_json(v: &bim::Value) -> Json {
    match v {
        bim::Value::Text(t) => json!(t),
        bim::Value::Int(i) => json!(i),
        bim::Value::Real(r) => json!(r),
        bim::Value::List(l) => json!(l.iter().map(bim_json).collect::<Vec<_>>()),
    }
}

fn bim_length(b: &bim::BimData) -> Option<f64> {
    b.props.iter().find_map(|(k, v)| match v {
        bim::Value::Real(x) if k.trim_end_matches("~User").ends_with("_Délka") => Some(*x),
        _ => None,
    })
}

/// Délka úseku s obloukem (bulge = tg čtvrtiny středového úhlu).
fn bulge_length(chord: f64, bulge: f64) -> f64 {
    if bulge.abs() < 1e-12 {
        return chord;
    }
    let angle = 4.0 * bulge.abs().atan();
    chord * angle / (2.0 * (angle / 2.0).sin())
}

fn pairs(n: usize, closed: bool) -> impl Iterator<Item = (usize, usize)> {
    (0..n.saturating_sub(usize::from(!closed))).map(move |i| (i, (i + 1) % n))
}

fn length(e: &EntityType) -> Option<f64> {
    Some(match e {
        EntityType::Line(l) => l.length(),
        EntityType::Arc(a) => a.arc_length().abs(),
        EntityType::Circle(c) => std::f64::consts::TAU * c.radius,
        EntityType::LwPolyline(p) => pairs(p.vertices.len(), p.is_closed)
            .map(|(i, j)| {
                let (a, b) = (&p.vertices[i], &p.vertices[j]);
                bulge_length((b.location.x - a.location.x).hypot(b.location.y - a.location.y), a.bulge)
            })
            .sum(),
        EntityType::Polyline2D(p) if !p.flags.is_spline_fit() => pairs(p.vertices.len(), p.flags.is_closed())
            .map(|(i, j)| {
                let (a, b) = (&p.vertices[i], &p.vertices[j]);
                bulge_length((b.location.x - a.location.x).hypot(b.location.y - a.location.y), a.bulge)
            })
            .sum(),
        EntityType::Polyline3D(p) => p.length(),
        _ => return None,
    })
}

/// Začátek, konec a půdorysná délka otevřené lomené čáry.
fn ends(e: &EntityType) -> Option<(Vector3, Vector3, f64)> {
    match e {
        EntityType::Line(l) => Some((l.start, l.end, (l.end.x - l.start.x).hypot(l.end.y - l.start.y))),
        EntityType::Polyline3D(p) if !p.flags.closed => {
            let v: Vec<Vector3> = p.vertices.iter().map(|v| v.position).collect();
            let flat = v.windows(2).map(|w| (w[1].x - w[0].x).hypot(w[1].y - w[0].y)).sum();
            Some((*v.first()?, *v.last()?, flat))
        }
        EntityType::LwPolyline(p) if !p.is_closed && p.elevation != 0.0 => {
            let z = Vector3::new(0.0, 0.0, p.elevation);
            Some((z, z, 0.0))
        }
        _ => None,
    }
}

fn closed_area(e: &EntityType) -> Option<f64> {
    let EntityType::LwPolyline(p) = e else { return None };
    if !p.is_closed || p.vertices.len() < 2 {
        return None;
    }
    let mut twice = 0.0;
    for (i, j) in pairs(p.vertices.len(), true) {
        let (a, b) = (p.vertices[i].location, p.vertices[j].location);
        let o = p.vertices[0].location;
        twice += (a.x - o.x) * (b.y - o.y) - (b.x - o.x) * (a.y - o.y);
        let bulge = p.vertices[i].bulge;
        if bulge.abs() > 1e-12 {
            let angle = 4.0 * bulge.atan();
            let r = (b.x - a.x).hypot(b.y - a.y) / (2.0 * (angle / 2.0).sin());
            twice += r * r * (angle - angle.sin());
        }
    }
    Some((twice / 2.0).abs())
}
