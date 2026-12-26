//! Hledání prvků podle podmínek, soupis obsahu a porovnání dvou výkresů.

use crate::{mtext, Cad};
use acadrust::entities::EntityType;
use acadrust::objects::ObjectType;
use acadrust::types::Handle;
use acadrust::CadDocument;
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, HashMap, HashSet};
use wasm_bindgen::prelude::*;

/// Zástupný znak `*`, velikost písmen nerozhoduje.
pub fn glob(pattern: &str, name: &str) -> bool {
    fn go(p: &[char], n: &[char]) -> bool {
        match p.first() {
            None => n.is_empty(),
            Some('*') => (0..=n.len()).any(|i| go(&p[1..], &n[i..])),
            Some(c) => n.first() == Some(c) && go(&p[1..], &n[1..]),
        }
    }
    let l = |s: &str| s.to_lowercase().chars().collect::<Vec<_>>();
    go(&l(pattern), &l(name))
}

/// Blok, do kterého patří prostor: prázdné nebo „Model“, název rozvržení, nebo `blok:NÁZEV`.
pub fn space(doc: &CadDocument, name: &str) -> Result<Handle, String> {
    if name.is_empty() || name.eq_ignore_ascii_case("model") {
        return Ok(doc.header.model_space_block_handle);
    }
    if let Some(b) = name.strip_prefix("blok:") {
        return doc.block_records.get(b).map(|r| r.handle).ok_or(format!("blok {b} ve výkresu není"));
    }
    doc.objects
        .values()
        .find_map(|o| match o {
            ObjectType::Layout(l) if l.name.eq_ignore_ascii_case(name) => Some(l.block_record),
            _ => None,
        })
        .ok_or(format!("rozvržení {name} ve výkresu není"))
}

/// Názvy prostorů podle handle bloku. Kótovací bloky a xrefy chybí schválně.
fn spaces(doc: &CadDocument) -> HashMap<Handle, String> {
    let layouts: HashMap<Handle, &str> = doc.objects.values().filter_map(|o| match o { ObjectType::Layout(l) => Some((l.block_record, l.name.as_str())), _ => None }).collect();
    doc.block_records
        .iter()
        .filter(|r| !r.flags.is_xref && !r.name.starts_with("*D") && !r.name.contains('|'))
        .map(|r| {
            let name = match layouts.get(&r.handle) {
                _ if r.handle == doc.header.model_space_block_handle => "Model".into(),
                Some(l) => (*l).to_string(),
                None => format!("blok:{}", r.name),
            };
            (r.handle, name)
        })
        .collect()
}

fn kind(e: &EntityType) -> String {
    let d = format!("{e:?}");
    d.split(['(', ' ']).next().unwrap_or("?").to_string()
}

fn insertion(e: &EntityType) -> [f64; 2] {
    let p = match e {
        EntityType::Text(t) => match t.alignment_point {
            Some(a) if a.x != 0.0 || a.y != 0.0 => a,
            _ => t.insertion_point,
        },
        EntityType::MText(t) => t.insertion_point,
        EntityType::Insert(i) => i.insert_point,
        EntityType::MultiLeader(m) => m.context.text_location,
        EntityType::AttributeDefinition(a) => a.insertion_point,
        _ => {
            let b = e.as_entity().bounding_box();
            return [(b.min.x + b.max.x) / 2.0, (b.min.y + b.max.y) / 2.0];
        }
    };
    [p.x, p.y]
}

/// Viditelné texty prvku: `(značka atributu, text, zápis)`.
fn texts_of(e: &EntityType) -> Vec<(Option<&str>, String, &str)> {
    match e {
        EntityType::Text(t) => vec![(None, t.value.clone(), &t.value)],
        EntityType::MText(t) => vec![(None, mtext::plain(&t.value).0, &t.value)],
        EntityType::MultiLeader(m) if m.context.has_text_contents => vec![(None, mtext::plain(&m.context.text_string).0, &m.context.text_string)],
        EntityType::AttributeDefinition(d) => vec![(Some(&d.tag), d.default_value.clone(), &d.default_value)],
        EntityType::Insert(i) => i.attributes.iter().map(|a| (Some(a.tag.as_str()), a.value.clone(), a.value.as_str())).collect(),
        EntityType::Dimension(d) => d.base().user_text.iter().filter(|t| !t.is_empty()).map(|t| (None, mtext::plain(t).0, t.as_str())).collect(),
        _ => vec![],
    }
}

/// Prvky podle `handles`, nebo podle podmínek ve `where`.
pub fn select(doc: &CadDocument, c: &Json) -> Result<Vec<Handle>, String> {
    if let Some(a) = c["handles"].as_array() {
        return Ok(a.iter().filter_map(|h| u64::from_str_radix(h.as_str()?, 16).ok()).map(Handle::from).collect());
    }
    if let Some(h) = c["handle"].as_str() {
        return Ok(u64::from_str_radix(h, 16).map(|h| vec![Handle::from(h)]).unwrap_or_default());
    }
    let w = &c["where"];
    let Some(rules) = w.as_object().filter(|o| !o.is_empty()) else {
        return match c["all"].as_bool() {
            Some(true) => Ok(find(doc, &json!({}))),
            _ => Err("chybí výběr: handles, where, nebo all".into()),
        };
    };
    const KNOWN: [&str; 7] = ["handle", "space", "layer", "kind", "text", "block", "within"];
    if let Some(k) = rules.keys().find(|k| !KNOWN.contains(&k.as_str())) {
        return Err(format!("podmínku {k} neznám (jde {})", KNOWN.join(", ")));
    }
    Ok(find(doc, w))
}

fn find(doc: &CadDocument, w: &Json) -> Vec<Handle> {
    let spaces = spaces(doc);
    // Podmínka může být jeden text, nebo seznam textů; stačí shoda s jedním.
    let any = |rule: &Json, name: &str| match rule {
        Json::Null => true,
        Json::String(p) => glob(p, name),
        Json::Array(a) => a.iter().filter_map(|p| p.as_str()).any(|p| glob(p, name)),
        _ => false,
    };
    let within: Option<Vec<f64>> = w["within"].as_array().map(|a| a.iter().filter_map(|v| v.as_f64()).collect());
    // Shodné pořadí při každém spuštění: podle handle.
    let mut out: Vec<Handle> = doc
        .entities()
        .filter(|e| {
            let c = e.common();
            let Some(s) = spaces.get(&c.owner_handle) else { return false };
            let space = match &w["space"] {
                Json::String(p) if p == "layouts" => !s.starts_with("blok:") && s != "Model",
                rule => any(rule, s),
            };
            space
                && (w["handle"].is_null() || any(&w["handle"], &format!("{:X}", c.handle.value())))
                && any(&w["layer"], &c.layer)
                && (w["kind"].is_null() || any(&w["kind"], &kind(e)))
                && (w["block"].is_null() || matches!(e, EntityType::Insert(i) if any(&w["block"], &i.block_name)))
                && w["text"].as_str().is_none_or(|t| texts_of(e).iter().any(|x| x.1.to_lowercase().contains(&t.to_lowercase())))
                && within.as_ref().is_none_or(|b| {
                    let p = insertion(e);
                    b.len() == 4 && p[0] >= b[0].min(b[2]) && p[0] <= b[0].max(b[2]) && p[1] >= b[1].min(b[3]) && p[1] <= b[1].max(b[3])
                })
        })
        .map(|e| e.common().handle)
        .collect();
    out.sort_by_key(|h| h.value());
    out
}

#[wasm_bindgen]
impl Cad {
    /// Všechny texty ve výkresu včetně rozvržení a definic bloků.
    pub fn list_texts(&self, filter: &str) -> Result<String, JsError> {
        let doc = self.doc.as_ref().ok_or_else(|| JsError::new("není otevřený výkres"))?;
        let w: Json = serde_json::from_str(filter).map_err(|e| JsError::new(&e.to_string()))?;
        let spaces = spaces(doc);
        let mut out = Vec::new();
        for e in find(doc, &w).into_iter().filter_map(|h| doc.get_entity(h)) {
            let (c, p) = (e.common(), insertion(e));
            let height = match e { EntityType::Text(t) => t.height, EntityType::MText(t) => t.height, _ => 0.0 };
            for (tag, text, raw) in texts_of(e) {
                let mut j = json!({ "handle": format!("{:X}", c.handle.value()), "kind": kind(e), "space": spaces[&c.owner_handle], "layer": c.layer, "text": text, "at": p, "height": height });
                if raw != text { j["raw"] = json!(raw); }
                if let Some(t) = tag { j["tag"] = json!(t); }
                if let EntityType::Insert(i) = e { j["block"] = json!(i.block_name); }
                out.push(j);
            }
        }
        Ok(json!(out).to_string())
    }

    /// Bloky, které jdou vložit: název, počet vložení, značky atributů a velikost.
    pub fn list_blocks(&self) -> String {
        let Some(doc) = &self.doc else { return "[]".into() };
        let mut used: HashMap<&str, usize> = HashMap::new();
        for e in doc.entities() {
            if let EntityType::Insert(i) = e { *used.entry(&i.block_name).or_default() += 1; }
        }
        let mut out: Vec<Json> = Vec::new();
        for r in doc.block_records.iter().filter(|r| !r.name.starts_with('*') && !r.name.contains('|')) {
            let tags: Vec<&str> = r.entity_handles.iter().filter_map(|h| match doc.get_entity(*h) { Some(EntityType::AttributeDefinition(d)) => Some(d.tag.as_str()), _ => None }).collect();
            out.push(json!({ "name": r.name, "used": used.get(r.name.as_str()), "tags": tags, "xref": r.flags.is_xref, "entities": r.entity_handles.len(), "dynamic": !r.insert_handles.is_empty() && used.get(r.name.as_str()).is_none() }));
        }
        out.sort_by_key(|j| j["name"].as_str().unwrap_or_default().to_lowercase());
        json!(out).to_string()
    }

    /// Co je v kterém prostoru: počty prvků podle druhu a hladiny listů.
    pub fn list_spaces(&self) -> String {
        let Some(doc) = &self.doc else { return "[]".into() };
        let spaces = spaces(doc);
        let mut out: BTreeMap<&str, BTreeMap<String, usize>> = BTreeMap::new();
        for e in doc.entities() {
            if let Some(s) = spaces.get(&e.common().owner_handle).filter(|s| !s.starts_with("blok:")) {
                *out.entry(s).or_default().entry(kind(e)).or_default() += 1;
            }
        }
        json!(out).to_string()
    }

    pub fn list_linetypes(&self) -> String {
        self.doc.as_ref().map_or("[]".into(), |d| json!(d.line_types.iter().map(|t| t.name.as_str()).collect::<Vec<_>>()).to_string())
    }

    pub fn select_where(&self, filter: &str) -> Result<String, JsError> {
        let doc = self.doc.as_ref().ok_or_else(|| JsError::new("není otevřený výkres"))?;
        let w: Json = serde_json::from_str(filter).map_err(|e| JsError::new(&e.to_string()))?;
        let list = select(doc, &json!({ "where": w })).map_err(|e| JsError::new(&e))?;
        let spaces = spaces(doc);
        let rows: Vec<Json> = list.iter().filter_map(|h| doc.get_entity(*h)).map(|e| {
            let c = e.common();
            let mut j = json!({ "handle": format!("{:X}", c.handle.value()), "kind": kind(e), "space": spaces[&c.owner_handle], "layer": c.layer, "at": insertion(e) });
            if let EntityType::Insert(i) = e { j["block"] = json!(i.block_name); j["scale"] = json!(i.x_scale()); j["angle"] = json!(i.rotation.to_degrees()); }
            j
        }).collect();
        Ok(json!(rows).to_string())
    }

    /// Nejčastější výška textu v prostoru, 0 když tam text není.
    pub fn common_height(&self, name: &str) -> f64 {
        let Some(doc) = &self.doc else { return 0.0 };
        let Ok(owner) = space(doc, name) else { return 0.0 };
        let mut n: HashMap<u64, usize> = HashMap::new();
        for e in doc.entities().filter(|e| e.common().owner_handle == owner) {
            let h = match e { EntityType::Text(t) => t.height, EntityType::MText(t) => t.height, _ => continue };
            *n.entry(((h * 1e4).round() / 1e4).to_bits()).or_default() += 1;
        }
        n.into_iter().max_by_key(|(h, k)| (*k, *h)).map_or(0.0, |(h, _)| f64::from_bits(h))
    }

    /// Body k uchopení, které nejdou poznat z čar: `x, y, z, druh, hladina` (1 polovina, 2 střed kružnice, 3 vložení, 4 konec).
    pub fn snap_points(&self, name: &str) -> Vec<f32> {
        let Some(doc) = &self.doc else { return vec![] };
        let Ok(owner) = space(doc, name) else { return vec![] };
        let mut out = Vec::new();
        for e in doc.entities().filter(|e| e.common().owner_handle == owner) {
            let Some(layer) = self.layer_names.iter().position(|l| *l == e.common().layer) else { continue };
            let mut add = |x: f64, y: f64, z: f64, k: f32| out.extend([(x - self.origin.x) as f32, (y - self.origin.y) as f32, (z - self.origin.z) as f32, k, layer as f32]);
            match e {
                EntityType::Polyline3D(p) => p.vertices.iter().for_each(|v| add(v.position.x, v.position.y, v.position.z, 4.0)),
                EntityType::Line(l) => {
                    add(l.start.x, l.start.y, l.start.z, 4.0);
                    add(l.end.x, l.end.y, l.end.z, 4.0);
                    add((l.start.x + l.end.x) / 2.0, (l.start.y + l.end.y) / 2.0, (l.start.z + l.end.z) / 2.0, 1.0);
                }
                EntityType::LwPolyline(p) if p.normal.z > 0.0 => {
                    let n = p.vertices.len();
                    p.vertices.iter().for_each(|v| add(v.location.x, v.location.y, p.elevation, 4.0));
                    for i in 0..if p.is_closed { n } else { n.saturating_sub(1) } {
                        let (a, b) = (&p.vertices[i], &p.vertices[(i + 1) % n]);
                        if a.bulge == 0.0 { add((a.location.x + b.location.x) / 2.0, (a.location.y + b.location.y) / 2.0, p.elevation, 1.0); }
                    }
                }
                EntityType::Circle(c) if c.normal.z > 0.0 => add(c.center.x, c.center.y, c.center.z, 2.0),
                EntityType::Arc(c) if c.normal.z > 0.0 => {
                    add(c.center.x, c.center.y, c.center.z, 2.0);
                    for g in [c.start_angle, c.end_angle] { add(c.center.x + c.radius * g.cos(), c.center.y + c.radius * g.sin(), c.center.z, 4.0); }
                }
                EntityType::Insert(i) if i.normal.z > 0.0 => add(i.insert_point.x, i.insert_point.y, i.insert_point.z, 3.0),
                EntityType::Point(p) => add(p.location.x, p.location.y, p.location.z, 3.0),
                _ => {}
            }
        }
        out
    }

    /// Čísla prvků, u kterých `snap_points` zná skutečné konce. Konce čárek jejich typu čáry nic neznamenají.
    pub fn snapped_ids(&self, name: &str) -> Vec<u32> {
        let Some(doc) = &self.doc else { return vec![] };
        let Ok(owner) = space(doc, name) else { return vec![] };
        let known = |e: &EntityType| match e {
            EntityType::Line(_) | EntityType::Polyline3D(_) => true,
            EntityType::LwPolyline(p) => p.normal.z > 0.0,
            EntityType::Circle(c) => c.normal.z > 0.0,
            EntityType::Arc(c) => c.normal.z > 0.0,
            _ => false,
        };
        self.ids.iter().enumerate().filter(|(_, h)| doc.get_entity(**h).is_some_and(|e| e.common().owner_handle == owner && known(e))).map(|(i, _)| i as u32).collect()
    }

    /// Rozdíl proti jinému souboru: co přibylo, zmizelo a co se změnilo.
    pub fn compare(&self, original: Vec<u8>) -> Result<String, JsError> {
        let new = self.doc.as_ref().ok_or_else(|| JsError::new("není otevřený výkres"))?;
        let old = crate::read(original).map_err(|e| JsError::new(&e))?;
        Ok(diff(&old, new).to_string())
    }
}

pub fn diff(old: &CadDocument, new: &CadDocument) -> Json {
    let names = |d: &CadDocument| spaces(d);
    let (so, sn) = (names(old), names(new));
    let place = |e: &EntityType, s: &HashMap<Handle, String>| s.get(&e.common().owner_handle).cloned().unwrap_or_else(|| "kóta nebo xref".into());
    let row = |e: &EntityType, s: &HashMap<Handle, String>| {
        json!({ "handle": format!("{:X}", e.common().handle.value()), "kind": kind(e), "space": place(e, s), "layer": e.common().layer, "text": texts_of(e).iter().map(|t| t.1.clone()).collect::<Vec<_>>().join(" | ") })
    };
    let (mut changed, mut added, mut removed, mut same) = (vec![], vec![], vec![], 0);
    let mut seen = HashSet::new();
    let mut sorted: Vec<&EntityType> = old.entities().collect();
    sorted.sort_by_key(|e| e.common().handle.value());
    for a in sorted {
        let h = a.common().handle;
        seen.insert(h);
        match new.get_entity(h) {
            None => removed.push(row(a, &so)),
            Some(b) if a == b => same += 1,
            Some(b) => {
                let mut j = row(b, &sn);
                let old_text = row(a, &so)["text"].clone();
                if old_text != j["text"] { j["before"] = old_text; }
                if a.common().layer != b.common().layer { j["layerBefore"] = json!(a.common().layer); }
                changed.push(j);
            }
        }
    }
    let mut fresh: Vec<&EntityType> = new.entities().filter(|e| !seen.contains(&e.common().handle)).collect();
    fresh.sort_by_key(|e| e.common().handle.value());
    added.extend(fresh.into_iter().map(|e| row(e, &sn)));
    let layers = |d: &CadDocument| d.layers.iter().map(|l| (l.name.clone(), format!("{:?} {} {:?} {:?} {}", l.color, l.line_type, l.line_weight, l.flags, l.is_plottable))).collect::<BTreeMap<_, _>>();
    let (lo, ln) = (layers(old), layers(new));
    json!({
        "same": same, "changed": changed, "added": added, "removed": removed,
        "layersAdded": ln.keys().filter(|k| !lo.contains_key(*k)).collect::<Vec<_>>(),
        "layersRemoved": lo.keys().filter(|k| !ln.contains_key(*k)).collect::<Vec<_>>(),
        "layersChanged": ln.iter().filter(|(k, v)| lo.get(*k).is_some_and(|x| x != *v)).map(|(k, _)| k).collect::<Vec<_>>(),
    })
}
