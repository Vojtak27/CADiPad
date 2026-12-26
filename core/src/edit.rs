//! Úpravy výkresu v paměti a uložení do nového DWG. Původní soubor se nemění.

use crate::{is_body, Cad};
use acadrust::entities::{EntityType, LwPolyline, Text};
use acadrust::objects::ObjectType;
use acadrust::types::{Color, Handle, Vector2, Vector3};
use acadrust::{CadDocument, DwgReader, DwgWriter};
use serde_json::{json, Value as Json};
use std::collections::BTreeMap;
use std::io::Cursor;
use wasm_bindgen::prelude::*;

const UNDO: usize = 20;

#[wasm_bindgen]
impl Cad {
    /// Provede jednu úpravu popsanou v JSON. Vrací počet, důvody přeskočení a dotčené prvky.
    pub fn edit(&mut self, command: &str) -> Result<String, JsError> {
        let c: Json = serde_json::from_str(command).map_err(|e| JsError::new(&e.to_string()))?;
        self.apply(&c).map(|v| v.to_string()).map_err(|e| JsError::new(&e))
    }

    pub fn undo(&mut self) -> bool {
        self.step(true)
    }

    pub fn redo(&mut self) -> bool {
        self.step(false)
    }

    /// `[lze zpět, lze znovu]`
    pub fn history(&self) -> Vec<u8> {
        vec![u8::from(!self.past.is_empty()), u8::from(!self.future.is_empty())]
    }

    /// Aktuální přehled hladin a délek po úpravě.
    pub fn overview(&self) -> String {
        self.doc.as_ref().map_or_else(|| "null".into(), |_| self.summary().to_string())
    }

    /// Čísla prvků v právě připravené geometrii podle handle.
    pub fn ids_of(&self, handles: &str) -> Vec<u32> {
        let wanted: Vec<u64> = handles.split(',').filter_map(|h| u64::from_str_radix(h, 16).ok()).collect();
        self.ids.iter().enumerate().filter(|(_, h)| wanted.contains(&h.value())).map(|(i, _)| i as u32).collect()
    }

    /// Nové DWG. Před vrácením se znovu načte a porovná s výkresem v paměti.
    pub fn save(&self) -> Result<Vec<u8>, JsError> {
        self.write().map_err(|e| JsError::new(&e))
    }
}

impl Cad {
    fn step(&mut self, back: bool) -> bool {
        let (from, to) = if back { (&mut self.past, &mut self.future) } else { (&mut self.future, &mut self.past) };
        let Some(doc) = from.pop() else { return false };
        if let Some(now) = self.doc.replace(doc) {
            to.push(now);
        }
        true
    }

    pub fn apply(&mut self, c: &Json) -> Result<Json, String> {
        let handles: Vec<Handle> = c["handles"]
            .as_array()
            .map(|a| a.iter().filter_map(|h| u64::from_str_radix(h.as_str()?, 16).ok()).map(Handle::from).collect())
            .unwrap_or_default();
        let op = c["op"].as_str().unwrap_or_default();
        let doc = self.doc.as_ref().ok_or("není otevřený výkres")?;
        let mut next = doc.clone();
        let mut skipped: BTreeMap<&'static str, usize> = BTreeMap::new();
        let mut touched: Vec<Handle> = Vec::new();
        let num = |k: &str| c[k].as_f64().filter(|v| v.is_finite()).unwrap_or(0.0);
        let layer = c["layer"].as_str().unwrap_or("0");
        let target = doc.layers.iter().find(|l| l.name == layer).map(|l| (l.name.clone(), l.handle, l.flags.locked));

        match op {
            "delete" | "move" | "copy" | "layer" => {
                let offset = Vector3::new(num("dx"), num("dy"), 0.0);
                if op == "layer" && target.is_none() {
                    return Err(format!("hladina {layer} ve výkresu není"));
                }
                for h in handles {
                    let Some(e) = doc.get_entity(h) else { continue };
                    if let Some(reason) = self.refuse(doc, e, op) {
                        *skipped.entry(reason).or_default() += 1;
                        continue;
                    }
                    match op {
                        "delete" => {
                            next.remove_entity(h);
                        }
                        "copy" => {
                            let mut copy = fresh(e.clone());
                            copy.translate(offset);
                            touched.push(next.add_entity(copy).map_err(|e| e.to_string())?);
                            continue;
                        }
                        _ => {
                            let e = next.get_entity_mut(h).ok_or("prvek zmizel")?;
                            e.common_mut().raw_record = None;
                            if op == "move" {
                                e.translate(offset);
                                if let EntityType::Insert(i) = e {
                                    for a in &mut i.attributes {
                                        a.common.raw_record = None;
                                    }
                                }
                            } else if let Some((name, handle, _)) = &target {
                                let common = e.common_mut();
                                common.layer.clone_from(name);
                                common.layer_handle = Some(*handle);
                            }
                        }
                    }
                    touched.push(h);
                }
            }
            "line" | "text" => {
                let Some((name, handle, locked)) = target else { return Err(format!("hladina {layer} ve výkresu není")) };
                if locked {
                    return Err(format!("hladina {name} je zamčená"));
                }
                let point = |p: &Json| Some(Vector2::new(p[0].as_f64()?, p[1].as_f64()?));
                let mut entity = if op == "line" {
                    let points: Vec<Vector2> = c["points"].as_array().map(|a| a.iter().filter_map(point).collect()).unwrap_or_default();
                    if points.len() < 2 {
                        return Err("křivka potřebuje aspoň dva body".into());
                    }
                    let mut line = LwPolyline::new();
                    for p in points {
                        line.add_point(p);
                    }
                    line.is_closed = c["closed"].as_bool().unwrap_or(false);
                    EntityType::LwPolyline(line)
                } else {
                    let at = point(&c["at"]).ok_or("chybí místo textu")?;
                    let value = c["text"].as_str().unwrap_or_default().trim();
                    let height = num("height");
                    if value.is_empty() || height <= 0.0 {
                        return Err("text potřebuje obsah a výšku".into());
                    }
                    let mut text = Text::new();
                    text.value = value.into();
                    text.height = height;
                    text.insertion_point = Vector3::new(at.x, at.y, 0.0);
                    text.style = text_style(doc);
                    EntityType::Text(text)
                };
                let common = entity.common_mut();
                common.layer = name;
                common.layer_handle = Some(handle);
                common.color = Color::ByLayer;
                touched.push(next.add_entity(entity).map_err(|e| e.to_string())?);
            }
            _ => return Err(format!("neznámá úprava {op}")),
        }
        if !touched.is_empty() {
            let before = self.doc.replace(next);
            self.past.extend(before);
            if self.past.len() > UNDO {
                self.past.remove(0);
            }
            self.future.clear();
        }
        let hex: Vec<String> = touched.iter().map(|h| format!("{:X}", h.value())).collect();
        Ok(json!({ "done": hex.len(), "handles": if op == "delete" { Vec::new() } else { hex }, "skipped": skipped }))
    }

    /// Co by se úpravou mohlo potichu poškodit, se raději neupraví.
    fn refuse(&self, doc: &CadDocument, e: &EntityType, op: &str) -> Option<&'static str> {
        let c = e.common();
        if doc.layers.iter().any(|l| l.name == c.layer && l.flags.locked) {
            return Some("je v zamčené hladině");
        }
        if op == "layer" {
            return None;
        }
        if self.bim_of(e).is_some() {
            return Some("má BIM vlastnosti, měnit jde jen hladina");
        }
        if op == "delete" {
            return None;
        }
        if is_body(e) {
            return Some("je 3D těleso");
        }
        if annotative(doc, e) {
            return Some("je popisek s více měřítky");
        }
        match e {
            EntityType::Hatch(h) if h.is_associative => Some("je šrafa svázaná s hranicí"),
            EntityType::Line(_)
            | EntityType::Circle(_)
            | EntityType::Arc(_)
            | EntityType::Ellipse(_)
            | EntityType::LwPolyline(_)
            | EntityType::Polyline2D(_)
            | EntityType::Polyline3D(_)
            | EntityType::Spline(_)
            | EntityType::Point(_)
            | EntityType::Solid(_)
            | EntityType::Text(_)
            | EntityType::MText(_)
            | EntityType::Insert(_)
            | EntityType::Hatch(_) => None,
            EntityType::MultiLeader(_) if op == "move" => None,
            _ => Some("je druh prvku, který zatím posouvat neumím"),
        }
    }

    pub fn write(&self) -> Result<Vec<u8>, String> {
        let doc = self.doc.as_ref().ok_or("není otevřený výkres")?;
        let bytes = DwgWriter::write_to_vec(doc).map_err(|e| e.to_string())?;
        let back = DwgReader::from_stream(Cursor::new(bytes.as_slice().to_vec())).read().map_err(|e| format!("uložený soubor nejde načíst: {e}"))?;
        let (a, b) = (census(doc), census(&back));
        for (kind, n) in &a {
            let m = b.get(kind).copied().unwrap_or(0);
            if *n != m {
                return Err(format!("kontrola uloženého souboru nesedí ({kind}: {n} a {m}), nic se neuložilo"));
            }
        }
        Ok(bytes)
    }
}

fn annotative(doc: &CadDocument, e: &EntityType) -> bool {
    e.common().xdictionary_handle.and_then(|h| doc.objects.get(&h)).is_some_and(
        |o| matches!(o, ObjectType::Dictionary(d) if d.entries.iter().any(|(k, _)| k.eq_ignore_ascii_case("AcDbContextDataManager"))),
    )
}

/// Kopie bez identity originálu: nové handle dostane při vložení.
fn fresh(mut e: EntityType) -> EntityType {
    let c = e.common_mut();
    c.handle = Handle::NULL;
    c.reactors.clear();
    c.xdictionary_handle = None;
    c.raw_record = None;
    match &mut e {
        EntityType::Insert(i) => {
            i.seqend_handle = None;
            for a in &mut i.attributes {
                a.common.handle = Handle::NULL;
                a.common.owner_handle = Handle::NULL;
                a.common.reactors.clear();
                a.common.xdictionary_handle = None;
                a.common.raw_record = None;
            }
        }
        EntityType::Polyline2D(p) => {
            p.seqend_handle = None;
            p.vertices.iter_mut().for_each(|v| v.handle = Handle::NULL);
        }
        EntityType::Polyline3D(p) => {
            p.seqend_handle = None;
            p.vertices.iter_mut().for_each(|v| v.handle = Handle::NULL);
        }
        _ => {}
    }
    e
}

/// Nejčastější styl textů ve výkresu, jinak aktuální.
fn text_style(doc: &CadDocument) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for e in doc.model_space_entities() {
        match e {
            EntityType::Text(t) => *counts.entry(&t.style).or_default() += 1,
            EntityType::MText(t) => *counts.entry(&t.style).or_default() += 1,
            _ => {}
        }
    }
    counts
        .into_iter()
        .filter(|(s, _)| doc.text_styles.get(s).is_some())
        .max_by_key(|(_, n)| *n)
        .map(|(s, _)| s.to_string())
        .unwrap_or_else(|| doc.header.current_text_style_name.clone())
}

/// Počty všeho podstatného; po uložení musí zůstat stejné.
fn census(doc: &CadDocument) -> BTreeMap<String, usize> {
    let mut out: BTreeMap<String, usize> = BTreeMap::new();
    let mut add = |k: String| *out.entry(k).or_default() += 1;
    for e in doc.entities() {
        add(format!("prvky v hladině {}", e.common().layer));
    }
    for o in doc.objects.values() {
        match o {
            ObjectType::Unknown { type_name, .. } => add(format!("objekty {type_name}")),
            ObjectType::Layout(_) => add("rozvržení".into()),
            ObjectType::XRecord(_) => add("záznamy".into()),
            _ => {}
        }
    }
    doc.layers.iter().for_each(|_| add("hladiny".into()));
    doc.block_records.iter().for_each(|_| add("bloky".into()));
    doc.line_types.iter().for_each(|_| add("typy čar".into()));
    doc.text_styles.iter().for_each(|_| add("styly textu".into()));
    out
}
