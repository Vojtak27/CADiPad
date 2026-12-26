//! Úpravy výkresu v paměti a uložení do nového DWG. Původní soubor se nemění.

use crate::{geom, import, is_body, mtext, query, Cad};
use acadrust::entities::{
    Arc, AttributeEntity, BoundaryEdge, BoundaryPath, BoundaryPathFlags, Circle, Dimension, DimensionAligned, DimensionLinear, DimensionRadius, EntityType, Hatch,
    HatchPattern, HatchPatternLine, Insert, LwPolyline, MText, Point, PolylineEdge, Solid, Text,
};
use acadrust::objects::ObjectType;
use acadrust::tables::{DimStyle, Layer};
use acadrust::types::{Color, Handle, LineWeight, Vector2, Vector3};
use acadrust::{CadDocument, DwgReader, DwgWriter};
use serde_json::{json, Value as Json};
use std::collections::BTreeMap;
use std::io::Cursor;
use wasm_bindgen::prelude::*;

const UNDO: usize = 20;
const ELSEWHERE: &str = "patří do modelu nebo na jiný list, uprav ho tam";

#[derive(Default)]
struct Report {
    changed: usize,
    touched: Vec<Handle>,
    skipped: BTreeMap<&'static str, usize>,
    steps: Vec<usize>,
}

impl Report {
    fn add(&mut self, h: Handle) {
        self.changed += 1;
        self.touched.push(h);
    }
}

fn handle(j: &Json) -> Option<Handle> {
    u64::from_str_radix(j.as_str()?, 16).ok().map(Handle::from)
}

/// Upravený prvek se musí zapsat znovu, ne z původních bajtů.
fn touch(e: &mut EntityType) {
    e.common_mut().raw_record = None;
    if let EntityType::Insert(i) = e {
        i.attributes.iter_mut().for_each(|a| a.common.raw_record = None);
    }
}

fn color(v: &Json) -> Result<Option<Color>, String> {
    let bad = || format!("barva {v} nejde přečíst");
    match v {
        Json::Null => Ok(None),
        Json::Number(n) => n.as_u64().filter(|n| (1..256).contains(n)).map(|n| Some(Color::Index(n as u8))).ok_or_else(bad),
        Json::String(s) if s.eq_ignore_ascii_case("bylayer") => Ok(Some(Color::ByLayer)),
        Json::String(s) if s.eq_ignore_ascii_case("byblock") => Ok(Some(Color::ByBlock)),
        Json::String(s) => {
            let x = s.strip_prefix('#').filter(|x| x.len() == 6).and_then(|x| u32::from_str_radix(x, 16).ok()).ok_or_else(bad)?;
            Ok(Some(Color::Rgb { r: (x >> 16) as u8, g: (x >> 8) as u8, b: x as u8 }))
        }
        _ => Err(bad()),
    }
}

/// Tloušťka v mm nebo `bylayer`; DWG zná jen pevnou řadu, vybere se nejbližší.
fn weight(v: &Json) -> Result<Option<LineWeight>, String> {
    match v {
        Json::Null => Ok(None),
        Json::String(s) if s.eq_ignore_ascii_case("bylayer") => Ok(Some(LineWeight::ByLayer)),
        Json::String(s) if s.eq_ignore_ascii_case("default") => Ok(Some(LineWeight::Default)),
        Json::Number(n) => {
            let w = n.as_f64().unwrap_or(0.0) * 100.0;
            let k = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
            Ok(k.into_iter().min_by_key(|x| (f64::from(*x) - w).abs() as i64).map(LineWeight::Value))
        }
        _ => Err(format!("tloušťka {v} nejde přečíst")),
    }
}

fn linetype(doc: &CadDocument, v: &Json) -> Result<Option<(String, Option<Handle>)>, String> {
    let Some(name) = v.as_str() else { return Ok(None) };
    if name.eq_ignore_ascii_case("bylayer") {
        return Ok(Some(("ByLayer".into(), None)));
    }
    let t = doc.line_types.get(name).ok_or(format!("typ čáry {name} ve výkresu není"))?;
    Ok(Some((t.name.clone(), Some(t.handle))))
}

/// Změna hladiny, barvy, typu čáry, tloušťky, měřítka čáry a výšky textu.
fn props(doc: &CadDocument, c: &Json, layer_needed: bool) -> Result<Box<dyn Fn(&mut EntityType)>, String> {
    let layer = match c["layer"].as_str() {
        Some(n) => Some(doc.layers.iter().find(|l| l.name.eq_ignore_ascii_case(n)).map(|l| (l.name.clone(), l.handle)).ok_or(format!("hladina {n} ve výkresu není"))?),
        None if layer_needed => return Err("chybí hladina".into()),
        None => None,
    };
    let (color, weight, linetype) = (color(&c["color"])?, weight(&c["lineweight"])?, linetype(doc, &c["linetype"])?);
    let ltscale = c["ltscale"].as_f64().filter(|v| *v > 0.0);
    let height = c["textheight"].as_f64().filter(|v| *v > 0.0);
    Ok(Box::new(move |e| {
        let k = e.common_mut();
        if let Some((name, handle)) = &layer {
            k.layer.clone_from(name);
            k.layer_handle = Some(*handle);
        }
        if let Some(x) = color {
            k.color = x;
            k.color_name = None;
            k.color_book_handle = None;
        }
        if let Some(x) = weight {
            k.line_weight = x;
        }
        if let Some((name, handle)) = &linetype {
            k.linetype.clone_from(name);
            k.linetype_handle = *handle;
        }
        if let Some(x) = ltscale {
            k.linetype_scale = x;
        }
        if let Some(h) = height {
            match e {
                EntityType::Text(t) => t.height = h,
                EntityType::MText(t) => t.height = h,
                _ => {}
            }
        }
    }))
}

fn set_layer(doc: &mut CadDocument, name: &str, c: &Json) -> Result<(), String> {
    let (color, weight, linetype) = (color(&c["color"])?, weight(&c["lineweight"])?, linetype(doc, &c["linetype"])?);
    let l = doc.layers.get_mut(name).ok_or("hladina zmizela")?;
    if let Some(x) = color {
        l.color = x;
        l.color_name = None;
        l.book_name = None;
    }
    if let Some(x) = weight {
        l.line_weight = x;
    }
    if let Some((x, _)) = linetype {
        l.line_type = if x == "ByLayer" { "Continuous".into() } else { x };
    }
    if let Some(x) = c["on"].as_bool() {
        l.flags.off = !x;
    }
    if let Some(x) = c["frozen"].as_bool() {
        l.flags.frozen = x;
    }
    if let Some(x) = c["locked"].as_bool() {
        l.flags.locked = x;
    }
    if let Some(x) = c["plot"].as_bool() {
        l.is_plottable = x;
    }
    Ok(())
}

fn move_grip(e: &mut EntityType, i: usize, p: [f64; 2]) -> bool {
    let set = |v: &mut Vector3| {
        v.x = p[0];
        v.y = p[1];
    };
    match e {
        EntityType::Line(l) if i == 0 => set(&mut l.start),
        EntityType::Line(l) if i == 1 => set(&mut l.end),
        EntityType::LwPolyline(l) => match l.vertices.get_mut(i) {
            Some(v) => v.location = Vector2::new(p[0], p[1]),
            None => return false,
        },
        EntityType::Circle(c) if i == 0 => set(&mut c.center),
        EntityType::Circle(c) => {
            let r = (p[0] - c.center.x).hypot(p[1] - c.center.y);
            if r <= 1e-9 {
                return false;
            }
            c.radius = r;
        }
        EntityType::Text(_) | EntityType::MText(_) | EntityType::Insert(_) | EntityType::Point(_) => {
            let from = match e {
                EntityType::Text(t) => t.insertion_point,
                EntityType::MText(t) => t.insertion_point,
                EntityType::Insert(t) => t.insert_point,
                EntityType::Point(t) => t.location,
                _ => unreachable!(),
            };
            e.translate(Vector3::new(p[0] - from.x, p[1] - from.y, 0.0));
        }
        _ => return false,
    }
    true
}

/// Kótovací styl s výškou textu přímo v jednotkách výkresu.
fn dim_style(doc: &mut CadDocument, h: f64) -> String {
    let name = format!("CADiPad {}", (h * 1e4).round() / 1e4);
    if !doc.dim_styles.contains(&name) {
        let mut s = DimStyle::new(&name);
        s.handle = doc.allocate_handle();
        s.dimtxsty = text_style(doc);
        s.dimtxsty_handle = doc.text_styles.get(&s.dimtxsty).map_or(Handle::NULL, |t| t.handle);
        (s.dimtxt, s.dimasz, s.dimexe, s.dimexo, s.dimgap, s.dimscale) = (h, h, h * 0.5, h * 0.5, h * 0.4, 1.0);
        (s.dimdec, s.dimtad, s.dimdsep, s.dimzin, s.dimtih, s.dimtoh) = (2, 1, 44, 0, false, false);
        let _ = doc.dim_styles.add(s);
    }
    name
}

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
    /// Body pro úpravu tvaru prvku podle handle.
    pub fn grips(&self, handle: &str) -> String {
        let h = u64::from_str_radix(handle, 16).map(Handle::from).unwrap_or(Handle::NULL);
        json!(self.grip_points(h)).to_string()
    }

    /// Druhý výkres, ze kterého se přenášejí bloky a prvky.
    pub fn load_source(&mut self, bytes: Vec<u8>) -> Result<(), JsError> {
        self.source = Some(crate::read(bytes).map_err(|e| JsError::new(&e))?);
        Ok(())
    }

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

    /// Provede úpravu nebo dávku úprav (`{"op":"batch","ops":[…]}`). Dávka platí celá, nebo vůbec.
    pub fn apply(&mut self, c: &Json) -> Result<Json, String> {
        let doc = self.doc.as_ref().ok_or("není otevřený výkres")?;
        let mut next = doc.clone();
        let mut report = Report::default();
        let single = [c.clone()];
        let ops: &[Json] = if c["op"] == "batch" { c["ops"].as_array().ok_or("dávka nemá ops")? } else { &single };
        for (i, op) in ops.iter().enumerate() {
            let before = report.changed;
            let r = self.one(&mut next, op, &mut report);
            report.steps.push(report.changed - before);
            r.map_err(|e| if ops.len() > 1 { format!("{}. úprava ({}): {e}", i + 1, op["op"].as_str().unwrap_or("?")) } else { e })?;
        }
        if report.changed > 0 {
            let before = self.doc.replace(next);
            self.past.extend(before);
            if self.past.len() > UNDO {
                self.past.remove(0);
            }
            self.future.clear();
        }
        let doc = self.doc.as_ref().unwrap();
        let mut hex: Vec<String> = Vec::new();
        for h in &report.touched {
            let s = format!("{:X}", h.value());
            if doc.get_entity(*h).is_some() && !hex.contains(&s) {
                hex.push(s);
            }
        }
        Ok(json!({ "done": report.changed, "handles": hex, "skipped": report.skipped, "steps": report.steps }))
    }

    fn one(&self, next: &mut CadDocument, c: &Json, report: &mut Report) -> Result<(), String> {
        let op = c["op"].as_str().unwrap_or_default();
        let num = |k: &str| c[k].as_f64().filter(|v| v.is_finite());
        let need = |k: &str| num(k).ok_or(format!("chybí číslo {k}"));
        let point = |p: &Json| Some([p[0].as_f64().filter(|v| v.is_finite())?, p[1].as_f64().filter(|v| v.is_finite())?]);
        let at = |k: &str| point(&c[k]).ok_or(format!("chybí bod {k}"));
        let text = |k: &str| c[k].as_str().unwrap_or_default();
        let v3 = |p: [f64; 2]| Vector3::new(p[0], p[1], 0.0);
        let force = c["force"].as_bool().unwrap_or(false);
        // Na listu je vidět i model, jeho prvky ale mají jiné souřadnice než papír.
        let geometry = matches!(op, "move" | "copy" | "rotate" | "scale" | "mirror" | "trim" | "extend" | "offset" | "fillet" | "explode" | "grip" | "vertex_add" | "vertex_del");
        let here = if geometry && c["space"].is_string() { Some(query::space(next, text("space"))?) } else { None };
        let elsewhere = |e: &EntityType| here.is_some_and(|o| e.common().owner_handle != o);
        for k in ["handle", "handle2"] {
            if handle(&c[k]).and_then(|h| next.get_entity(h)).is_some_and(elsewhere) {
                return Err(ELSEWHERE.into());
            }
        }
        match op {
            // ---- přesun a vlastnosti vybraných prvků
            "delete" | "move" | "copy" | "rotate" | "scale" | "mirror" | "layer" | "props" => {
                let handles = query::select(next, c)?;
                let change: Box<dyn Fn(&mut EntityType)> = match op {
                    "move" | "copy" => {
                        let d = Vector3::new(num("dx").unwrap_or(0.0), num("dy").unwrap_or(0.0), num("dz").unwrap_or(0.0));
                        Box::new(move |e| e.translate(d))
                    }
                    "rotate" => {
                        let (p, a) = (v3(at("at")?), need("angle")?.to_radians());
                        Box::new(move |e| e.as_entity_mut().rotate(p, a))
                    }
                    "scale" => {
                        let (p, k) = (v3(at("at")?), need("factor")?);
                        if k <= 0.0 {
                            return Err("měřítko musí být kladné".into());
                        }
                        Box::new(move |e| e.as_entity_mut().apply_scaling_with_origin(Vector3::new(k, k, k), p))
                    }
                    "mirror" => {
                        let (a, b) = (v3(at("a")?), v3(at("b")?));
                        if (b - a).length() < 1e-9 {
                            return Err("osa zrcadlení potřebuje dva různé body".into());
                        }
                        Box::new(move |e| e.as_entity_mut().mirror(a, b))
                    }
                    "layer" | "props" => props(next, c, op == "layer")?,
                    _ => Box::new(|_| {}),
                };
                let keep = op == "copy" || c["keep"].as_bool().unwrap_or(false);
                let times = if op == "copy" { num("times").unwrap_or(1.0).clamp(1.0, 500.0) as usize } else { 1 };
                for h in handles {
                    let Some(e) = next.get_entity(h).cloned() else { continue };
                    if let Some(reason) = self.refuse(next, &e, op, force).or(elsewhere(&e).then_some(ELSEWHERE)) {
                        *report.skipped.entry(reason).or_default() += 1;
                        continue;
                    }
                    if op == "delete" {
                        next.remove_entity(h);
                        report.changed += 1;
                    } else if keep && !matches!(op, "layer" | "props") {
                        let mut copy = fresh(e);
                        for _ in 0..times {
                            change(&mut copy);
                            report.add(next.add_entity(copy.clone()).map_err(|e| e.to_string())?);
                        }
                    } else {
                        let e = next.get_entity_mut(h).ok_or("prvek zmizel")?;
                        touch(e);
                        change(e);
                        report.add(h);
                    }
                }
            }
            // ---- čáry
            "trim" | "extend" | "offset" | "fillet" => {
                let h = handle(&c["handle"]).ok_or("chybí prvek")?;
                let click = at("at")?;
                let e = self.free(next, h, force)?;
                let path = geom::Path::of(&e, click).ok_or("tohle umím jen s čárou, křivkou, obloukem a kružnicí")?;
                let hidden: Vec<&str> = c["hidden"].as_array().map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                let owner = e.common().owner_handle;
                let others = |doc: &CadDocument| -> Vec<geom::Path> {
                    doc.entities()
                        .filter(|o| o.common().handle != h && o.common().owner_handle == owner && !hidden.contains(&o.common().layer.as_str()))
                        .filter_map(|o| geom::Path::of(o, click))
                        .collect()
                };
                let results = match op {
                    "trim" => path.trim(&others(next), [0.0, 0.0]).ok_or("tuhle čáru tu nic neprotíná")?,
                    "extend" => vec![path.extend(&others(next), [0.0, 0.0]).ok_or("v prodloužení konce není žádná čára")?],
                    "offset" => {
                        let d = need("distance")?;
                        let side = at("side")?;
                        let o = path.offset(d, [side[0] - click[0], side[1] - click[1]]).filter(|_| d > 0.0).ok_or("takhle daleko odsadit nejde")?;
                        report.add(next.add_entity(o.entity(&fresh(e))).map_err(|e| e.to_string())?);
                        return Ok(());
                    }
                    _ => {
                        let r = num("radius").unwrap_or(0.0);
                        let h2 = handle(&c["handle2"]).ok_or("chybí druhá čára")?;
                        let click2 = at("at2")?;
                        if h == h2 {
                            let (u, v) = (path.nearest([0.0, 0.0]).0.floor() as usize, path.nearest([click2[0] - click[0], click2[1] - click[1]]).0.floor() as usize);
                            let n = path.segs.len();
                            let corner = if u + 1 == v || (path.closed && v == 0 && u + 1 == n) { v } else if v + 1 == u || (path.closed && u == 0 && v + 1 == n) { u } else { return Err("klepni na dva sousední úseky křivky".into()) };
                            let Some(EntityType::LwPolyline(p)) = next.get_entity_mut(h) else { return Err("zaoblit jde roh křivky nebo dvě úsečky".into()) };
                            if !geom::round_vertex(p, corner, r) {
                                return Err("takový poloměr se do rohu nevejde".into());
                            }
                            p.common.raw_record = None;
                            report.add(h);
                            return Ok(());
                        }
                        let e2 = self.free(next, h2, force)?;
                        let path2 = geom::Path::of(&e2, click).ok_or("zaoblit jde roh křivky nebo dvě úsečky")?;
                        let (a, b, arc) = path.fillet([0.0, 0.0], &path2, [click2[0] - click[0], click2[1] - click[1]], r).ok_or("tyhle čáry takhle zaoblit nejde")?;
                        for (h, new) in [(h, a.entity(&e)), (h2, b.entity(&e2))] {
                            let x = next.get_entity_mut(h).ok_or("prvek zmizel")?;
                            *x = new;
                            touch(x);
                            report.add(h);
                        }
                        if let Some(k) = arc {
                            let mut x = EntityType::Arc(Arc::from_center_radius_angles(v3([k[0], k[1]]), k[2], k[3], k[4]));
                            *x.common_mut() = fresh(e).common().clone();
                            report.add(next.add_entity(x).map_err(|e| e.to_string())?);
                        }
                        return Ok(());
                    }
                };
                for (i, r) in results.iter().enumerate() {
                    if i == 0 {
                        let mut n = r.entity(&e);
                        touch(&mut n);
                        if std::mem::discriminant(&n) == std::mem::discriminant(&e) {
                            *next.get_entity_mut(h).ok_or("prvek zmizel")? = n;
                            report.add(h);
                        } else {
                            next.remove_entity(h);
                            let mut n = fresh(n);
                            n.common_mut().owner_handle = owner;
                            report.add(next.add_entity(n).map_err(|e| e.to_string())?);
                        }
                    } else {
                        report.add(next.add_entity(r.entity(&fresh(e.clone()))).map_err(|e| e.to_string())?);
                    }
                }
            }
            "explode" => {
                for h in query::select(next, c)? {
                    let Some(e) = next.get_entity(h).cloned() else { continue };
                    let why = self.refuse(next, &e, op, force).or(elsewhere(&e).then_some(ELSEWHERE)).or(match &e {
                        EntityType::Insert(i) if !i.attributes.is_empty() => Some("je blok s atributy, rozpadem by se ztratily"),
                        EntityType::Insert(i) if next.block_records.get(&i.block_name).is_some_and(|b| b.flags.is_xref) => Some("je připojený výkres"),
                        EntityType::Insert(_) | EntityType::LwPolyline(_) => None,
                        _ => Some("nejde rozložit"),
                    });
                    if let Some(reason) = why {
                        *report.skipped.entry(reason).or_default() += 1;
                        continue;
                    }
                    let parts = next.explode_entity(&e);
                    if parts.is_empty() {
                        *report.skipped.entry("nejde rozložit").or_default() += 1;
                        continue;
                    }
                    let owner = e.common().owner_handle;
                    next.remove_entity(h);
                    for mut p in parts {
                        p.common_mut().owner_handle = owner;
                        report.add(next.add_entity(p).map_err(|e| e.to_string())?);
                    }
                }
            }
            "grip" | "vertex_add" | "vertex_del" => {
                let h = handle(&c["handle"]).ok_or("chybí prvek")?;
                self.free(next, h, force)?;
                let i = c["index"].as_u64().unwrap_or(0) as usize;
                let e = next.get_entity_mut(h).ok_or("prvek zmizel")?;
                let ok = match op {
                    "grip" => {
                        let p = at("to")?;
                        move_grip(e, i, p)
                    }
                    "vertex_add" => {
                        let p = at("at")?;
                        let path = geom::Path::of(e, p);
                        match (e, path) {
                            (EntityType::LwPolyline(l), Some(path)) => {
                                let k = path.nearest([0.0, 0.0]).0.floor() as usize;
                                let k = k.min(path.segs.len() - 1);
                                if l.vertices.get(k).is_some_and(|v| v.bulge == 0.0) {
                                    let mut v = l.vertices[k].clone();
                                    v.location = Vector2::new(p[0], p[1]);
                                    l.vertices.insert(k + 1, v);
                                    true
                                } else {
                                    false
                                }
                            }
                            _ => false,
                        }
                    }
                    _ => match e {
                        EntityType::LwPolyline(l) if l.vertices.len() > 2 && i < l.vertices.len() => {
                            l.vertices.remove(i);
                            true
                        }
                        _ => false,
                    },
                };
                if !ok {
                    return Err("tenhle bod takhle upravit nejde".into());
                }
                touch(next.get_entity_mut(h).unwrap());
                report.add(h);
            }
            // ---- nové prvky
            "line" | "rect" | "circle" | "arc" | "text" | "mtext" | "point" | "label" | "hatch" | "insert" | "dim" => {
                let layer = c["layer"].as_str().unwrap_or("0");
                let (name, lh, locked) = next.layers.iter().find(|l| l.name.eq_ignore_ascii_case(layer)).map(|l| (l.name.clone(), l.handle, l.flags.locked)).ok_or(format!("hladina {layer} ve výkresu není"))?;
                if locked && !force {
                    return Err(format!("hladina {name} je zamčená"));
                }
                let owner = query::space(next, text("space"))?;
                let height = || need("height").and_then(|h| if h > 0.0 { Ok(h) } else { Err("výška textu musí být kladná".to_string()) });
                let label = |value: &str, p: [f64; 2], h: f64| {
                    let mut t = Text::new();
                    t.value = value.into();
                    t.height = h;
                    t.insertion_point = v3(p);
                    t.rotation = num("angle").unwrap_or(0.0).to_radians();
                    t.style = text_style(next);
                    t
                };
                let poly = |points: &[[f64; 2]], closed: bool| {
                    let mut l = LwPolyline::new();
                    points.iter().for_each(|p| l.add_point(Vector2::new(p[0], p[1])));
                    l.is_closed = closed;
                    l
                };
                let points = || -> Vec<[f64; 2]> { c["points"].as_array().map(|a| a.iter().filter_map(point).collect()).unwrap_or_default() };
                let mut out: Vec<EntityType> = Vec::new();
                match op {
                    "line" => {
                        let p = points();
                        if p.len() < 2 {
                            return Err("křivka potřebuje aspoň dva body".into());
                        }
                        let mut l = poly(&p, c["closed"].as_bool().unwrap_or(false));
                        l.constant_width = num("width").unwrap_or(0.0).max(0.0);
                        out.push(EntityType::LwPolyline(l));
                    }
                    "rect" => {
                        let (a, b) = (at("a")?, at("b")?);
                        if (a[0] - b[0]).abs() < 1e-9 || (a[1] - b[1]).abs() < 1e-9 {
                            return Err("obdélník potřebuje dva různé rohy".into());
                        }
                        out.push(EntityType::LwPolyline(poly(&[a, [b[0], a[1]], b, [a[0], b[1]]], true)));
                    }
                    "circle" => {
                        let r = need("radius")?;
                        if r <= 0.0 {
                            return Err("poloměr musí být kladný".into());
                        }
                        out.push(EntityType::Circle(Circle::from_center_radius(v3(at("at")?), r)));
                    }
                    "arc" => {
                        let p = points();
                        let k = (p.len() == 3).then(|| geom::arc3(p[0], p[1], p[2])).flatten().ok_or("oblouk potřebuje tři body, které neleží v přímce")?;
                        out.push(EntityType::Arc(Arc::from_center_radius_angles(v3([k[0], k[1]]), k[2], k[3], k[4])));
                    }
                    "point" => out.push(EntityType::Point(Point::at(v3(at("at")?)))),
                    "text" | "mtext" => {
                        let value = text("text").trim();
                        if value.is_empty() {
                            return Err("text je prázdný".into());
                        }
                        let (p, h) = (at("at")?, height()?);
                        if op == "mtext" || value.contains('\n') {
                            let mut m = MText::new();
                            m.value = mtext::escape(value);
                            m.height = h;
                            m.insertion_point = v3(p);
                            m.rectangle_width = num("width").unwrap_or(0.0);
                            m.rotation = num("angle").unwrap_or(0.0).to_radians();
                            m.style = text_style(next);
                            out.push(EntityType::MText(Box::new(m)));
                        } else {
                            out.push(EntityType::Text(label(value, p, h)));
                        }
                    }
                    // Popisek se šipkou: šipka, odkaz, polička a text nad ní.
                    "label" => {
                        let value = text("text").trim();
                        let p = points();
                        if value.is_empty() || p.len() < 2 {
                            return Err("popisek potřebuje text, špičku šipky a místo textu".into());
                        }
                        let h = height()?;
                        let (tip, to) = (p[0], p[1]);
                        let d = [to[0] - tip[0], to[1] - tip[1]];
                        let l = d[0].hypot(d[1]);
                        if l < 1e-9 {
                            return Err("popisek potřebuje dva různé body".into());
                        }
                        let k = (h * 1.2).min(l * 0.5) / l;
                        let wide = value.lines().map(|x| x.chars().count()).max().unwrap_or(1) as f64 * h * 0.85;
                        let dir = if d[0] < 0.0 { -1.0 } else { 1.0 };
                        let (e, n) = ([tip[0] + d[0] * k, tip[1] + d[1] * k], [-d[1] * k * 0.18, d[0] * k * 0.18]);
                        out.push(EntityType::LwPolyline(poly(&[e, to, [to[0] + dir * wide, to[1]]], false)));
                        out.push(EntityType::Solid(Solid::triangle(v3(tip), v3([e[0] + n[0], e[1] + n[1]]), v3([e[0] - n[0], e[1] - n[1]]))));
                        let start = [if dir < 0.0 { to[0] - wide } else { to[0] } + h * 0.2, to[1] + h * 0.4];
                        for (i, row) in value.lines().rev().enumerate() {
                            out.push(EntityType::Text(label(row, [start[0], start[1] + i as f64 * h * 1.6], h)));
                        }
                    }
                    "hatch" => {
                        let mut paths = Vec::new();
                        for h in query::select(next, c)? {
                            if let Some(EntityType::LwPolyline(l)) = next.get_entity(h) {
                                if l.is_closed || l.vertices.first().zip(l.vertices.last()).is_some_and(|(a, b)| (a.location.x - b.location.x).hypot(a.location.y - b.location.y) < 1e-6) {
                                    paths.push(l.vertices.iter().map(|v| Vector3::new(v.location.x, v.location.y, v.bulge)).collect::<Vec<_>>());
                                }
                            } else if let Some(EntityType::Circle(k)) = next.get_entity(h) {
                                paths.push(vec![Vector3::new(k.center.x + k.radius, k.center.y, 1.0), Vector3::new(k.center.x - k.radius, k.center.y, 1.0)]);
                            }
                        }
                        let p = points();
                        if p.len() > 2 {
                            paths.push(p.iter().map(|p| v3(*p)).collect());
                        }
                        if paths.is_empty() {
                            return Err("šrafa potřebuje uzavřenou křivku nebo kružnici".into());
                        }
                        let mut h = if text("pattern") == "lines" {
                            let s = need("spacing")?;
                            if s <= 0.0 {
                                return Err("rozteč šrafy musí být kladná".into());
                            }
                            let a = num("angle").unwrap_or(45.0).to_radians();
                            let mut p = HatchPattern::new("ANSI31");
                            p.add_line(HatchPatternLine { angle: a, base_point: Vector2::ZERO, offset: Vector2::new(-a.sin() * s, a.cos() * s), dash_lengths: vec![] });
                            let mut h = Hatch::new();
                            h.pattern = p;
                            h.is_solid = false;
                            // Vzor ANSI31 má rozteč 3,175 a sklon 45°.
                            h.pattern_scale = s / 3.175;
                            h.pattern_angle = a - std::f64::consts::FRAC_PI_4;
                            h
                        } else {
                            Hatch::solid()
                        };
                        for v in paths {
                            let mut b = BoundaryPath::with_flags(BoundaryPathFlags::from_bits(3));
                            b.add_edge(BoundaryEdge::Polyline(PolylineEdge { vertices: v, is_closed: true }));
                            h.add_path(b);
                        }
                        out.push(EntityType::Hatch(Box::new(h)));
                    }
                    "insert" => {
                        let block = text("block");
                        let r = next.block_records.get(block).filter(|b| !b.name.starts_with('*')).ok_or(format!("blok {block} ve výkresu není"))?;
                        if r.handle == owner {
                            return Err("blok nejde vložit do sebe".into());
                        }
                        let mut i = Insert::new(r.name.clone(), v3(at("at")?));
                        let k = num("scale").filter(|k| *k > 0.0).unwrap_or(1.0);
                        i.set_x_scale(k);
                        i.set_y_scale(k);
                        i.set_z_scale(k);
                        i.rotation = num("angle").unwrap_or(0.0).to_radians();
                        let (base, rot, to) = (r.base_point, i.rotation, i.insert_point);
                        for h in &r.entity_handles {
                            let Some(EntityType::AttributeDefinition(d)) = next.get_entity(*h) else { continue };
                            let mut a = EntityType::AttributeEntity(AttributeEntity::from_definition(d, c["attributes"][&d.tag].as_str().map(str::to_string)));
                            a.translate(Vector3::new(-base.x, -base.y, -base.z));
                            a.as_entity_mut().apply_scaling_with_origin(Vector3::new(k, k, k), Vector3::ZERO);
                            a.as_entity_mut().rotate(Vector3::ZERO, rot);
                            a.translate(to);
                            if let EntityType::AttributeEntity(a) = a {
                                i.attributes.push(a);
                            }
                        }
                        out.push(EntityType::Insert(i));
                    }
                    _ => {
                        let h = height()?;
                        let kind = text("kind");
                        let (a, b) = match handle(&c["handle"]).and_then(|h| next.get_entity(h)) {
                            // Poloměr kružnice nebo oblouku směrem k bodu `at`.
                            Some(e) if kind == "radius" => {
                                let (o, r) = match e {
                                    EntityType::Circle(k) => (k.center, k.radius),
                                    EntityType::Arc(k) => (k.center, k.radius),
                                    _ => return Err("poloměr má jen kružnice nebo oblouk".into()),
                                };
                                let p = v3(at("at")?);
                                let d = Vector3::new(p.x - o.x, p.y - o.y, 0.0);
                                if d.length() < 1e-9 {
                                    return Err("klepni na kružnici, ne do jejího středu".into());
                                }
                                let o = Vector3::new(o.x, o.y, 0.0);
                                (o, o + d * (r / d.length()))
                            }
                            _ => (v3(at("a")?), v3(at("b")?)),
                        };
                        if (b - a).length() < 1e-9 {
                            return Err("kóta potřebuje dva různé body".into());
                        }
                        let mut d = match kind {
                            "horizontal" | "vertical" => {
                                let p = v3(at("at")?);
                                let mut d = if kind == "vertical" { DimensionLinear::vertical(a, b) } else { DimensionLinear::horizontal(a, b) };
                                d.definition_point = if kind == "vertical" { Vector3::new(p.x, b.y, 0.0) } else { Vector3::new(b.x, p.y, 0.0) };
                                d.base.actual_measurement = d.measurement();
                                Dimension::Linear(d)
                            }
                            "radius" => Dimension::Radius(DimensionRadius::new(a, b)),
                            _ => {
                                let p = v3(at("at")?);
                                let u = b - a;
                                let mut d = DimensionAligned::new(a, b);
                                d.set_offset((u.x * (p.y - a.y) - u.y * (p.x - a.x)) / u.length());
                                Dimension::Aligned(d)
                            }
                        };
                        d.base_mut().style_name = dim_style(next, h);
                        out.push(EntityType::Dimension(Box::new(d)));
                    }
                }
                let paint = props(next, c, false).ok();
                for mut e in out {
                    if let Some(p) = &paint {
                        p(&mut e);
                    }
                    if let EntityType::Insert(i) = &mut e {
                        for a in &mut i.attributes {
                            if a.common.layer == "0" {
                                a.common.layer.clone_from(&name);
                            }
                        }
                    }
                    let common = e.common_mut();
                    common.layer.clone_from(&name);
                    common.layer_handle = Some(lh);
                    common.owner_handle = owner;
                    // Odkazy a kóty se kreslí plně i v hladině s čárkovaným typem čáry.
                    if matches!(op, "label" | "dim") && c["linetype"].is_null() {
                        if let Some(t) = next.line_types.get("Continuous") {
                            common.linetype.clone_from(&t.name);
                            common.linetype_handle = Some(t.handle);
                        }
                    }
                    let is_dim = matches!(e, EntityType::Dimension(_));
                    let h = next.add_entity(e).map_err(|e| e.to_string())?;
                    if is_dim {
                        next.build_dimension_block(h).map_err(|e| format!("kótu se nepodařilo vykreslit: {e}"))?;
                    }
                    report.add(h);
                }
            }
            // ---- texty
            "settext" | "replace" => {
                let find = text("find");
                if op == "replace" && find.is_empty() {
                    return Err("chybí hledaný text".into());
                }
                let new = text(if op == "replace" { "with" } else { "text" });
                let whole = c["whole"].as_bool().unwrap_or(false);
                let tag = c["tag"].as_str();
                let work = |raw: &str, formatted: bool| -> Option<(String, usize)> {
                    if op == "replace" {
                        return mtext::replace(raw, find, new, whole, formatted);
                    }
                    let out = if formatted { mtext::set(raw, new) } else { new.replace('\n', " ") };
                    (out != raw).then_some((out, 1))
                };
                for h in query::select(next, c)? {
                    let Some(e) = next.get_entity(h).cloned() else { continue };
                    let mut e = e;
                    let mut n = 0;
                    let mut put = |v: &mut String, formatted: bool| {
                        if let Some((t, k)) = work(v, formatted) {
                            *v = t;
                            n += k;
                        }
                    };
                    match &mut e {
                        EntityType::Text(t) if tag.is_none() => put(&mut t.value, false),
                        EntityType::MText(t) if tag.is_none() => put(&mut t.value, true),
                        EntityType::MultiLeader(m) if tag.is_none() && m.context.has_text_contents => put(&mut m.context.text_string, true),
                        EntityType::AttributeDefinition(d) if tag.is_none_or(|t| t.eq_ignore_ascii_case(&d.tag)) => {
                            put(&mut d.default_value, false);
                            if let Some(m) = &mut d.embedded_mtext {
                                put(&mut m.value, true);
                            }
                        }
                        EntityType::Dimension(d) if op == "replace" => {
                            if let Some(t) = &mut d.base_mut().user_text {
                                put(t, true);
                            }
                        }
                        EntityType::Insert(i) => {
                            for a in &mut i.attributes {
                                if tag.is_some_and(|t| !t.eq_ignore_ascii_case(&a.tag)) || (tag.is_none() && op == "settext") {
                                    continue;
                                }
                                if let Some((t, k)) = work(&a.value, false) {
                                    a.set_value(t);
                                    n += k;
                                }
                            }
                        }
                        _ => {}
                    }
                    if n == 0 {
                        continue;
                    }
                    if let Some(reason) = self.refuse(next, &e, "settext", force) {
                        *report.skipped.entry(reason).or_default() += 1;
                        continue;
                    }
                    if let EntityType::MText(t) = &mut e {
                        // Uložená výška odstavce platí, dokud má stejně řádků.
                        let rows = |v: &str| mtext::plain(v).0.matches('\n').count();
                        if let Some(EntityType::MText(old)) = next.get_entity(h) {
                            if rows(&old.value) != rows(&t.value) {
                                t.extents_height = 0.0;
                            }
                        }
                        t.extents_width = 0.0;
                    }
                    touch(&mut e);
                    let dim = matches!(e, EntityType::Dimension(_));
                    *next.get_entity_mut(h).ok_or("prvek zmizel")? = e;
                    if dim && next.build_dimension_block(h).is_err() {
                        return Err("kótu s upraveným textem se nepodařilo překreslit".into());
                    }
                    report.add(h);
                }
            }
            // ---- hladiny a rozvržení
            "newlayer" => {
                let name = text("name").trim().to_string();
                if name.is_empty() || name.contains(['<', '>', '/', '\\', '"', ':', ';', '?', '*', '|', ',', '=', '`']) {
                    return Err("název hladiny je prázdný nebo má nepovolený znak".into());
                }
                if next.layers.contains(&name) {
                    return Err(format!("hladina {name} už ve výkresu je"));
                }
                let mut l = next.layers.iter().find(|l| l.name == "0").cloned().unwrap_or_else(|| Layer::new("0"));
                l.handle = next.allocate_handle();
                l.name = name.clone();
                l.flags = Default::default();
                l.line_type = "Continuous".into();
                l.line_weight = LineWeight::Default;
                l.color = Color::Index(7);
                next.layers.add(l).map_err(|e| e.to_string())?;
                set_layer(next, &name, c)?;
                report.changed += 1;
            }
            "setlayer" => {
                let names: Vec<String> = next.layers.iter().filter(|l| query::glob(text("name"), &l.name)).map(|l| l.name.clone()).collect();
                if names.is_empty() {
                    return Err(format!("hladina {} ve výkresu není", text("name")));
                }
                for n in names {
                    set_layer(next, &n, c)?;
                    report.changed += 1;
                }
            }
            "renamelayer" => {
                next.rename_layer(text("from"), text("to")).map_err(|e| e.to_string())?;
                report.changed += 1;
            }
            "renamelayout" => {
                let (from, to) = (text("from"), text("to").trim());
                let taken = |n: &str| next.objects.values().any(|o| matches!(o, ObjectType::Layout(l) if l.name.eq_ignore_ascii_case(n)));
                if to.is_empty() || to.eq_ignore_ascii_case("model") || from.eq_ignore_ascii_case("model") || (taken(to) && !from.eq_ignore_ascii_case(to)) {
                    return Err(format!("rozvržení nejde přejmenovat na „{to}“"));
                }
                let h = next.objects.iter().find_map(|(h, o)| matches!(o, ObjectType::Layout(l) if l.name.eq_ignore_ascii_case(from)).then_some(*h)).ok_or(format!("rozvržení {from} ve výkresu není"))?;
                let dict = next.header.acad_layout_dict_handle;
                if let Some(ObjectType::Dictionary(d)) = next.objects.get_mut(&dict) {
                    for e in &mut d.entries {
                        if e.1 == h {
                            e.0 = to.into();
                        }
                    }
                }
                if let Some(ObjectType::Layout(l)) = next.objects.get_mut(&h) {
                    l.name = to.into();
                }
                report.changed += 1;
            }
            // ---- z jiného výkresu
            "import_block" => {
                let src = self.source.as_ref().ok_or("není načtený zdrojový výkres")?;
                let name = text("block");
                let as_name = c["as"].as_str().unwrap_or(name);
                import::block(next, src, name, as_name, c["overwrite"].as_bool().unwrap_or(false))?;
                report.changed += 1;
            }
            "import" => {
                let src = self.source.as_ref().ok_or("není načtený zdrojový výkres")?;
                let owner = query::space(next, text("to"))?;
                let d = Vector3::new(num("dx").unwrap_or(0.0), num("dy").unwrap_or(0.0), 0.0);
                for h in query::select(src, c)? {
                    let Some(e) = src.get_entity(h) else { continue };
                    match import::entity(next, src, e, 0)? {
                        Some(mut e) => {
                            e.translate(d);
                            e.common_mut().owner_handle = owner;
                            report.add(next.add_entity(e).map_err(|e| e.to_string())?);
                        }
                        None => *report.skipped.entry("je druh prvku, který přenést neumím").or_default() += 1,
                    }
                }
            }
            _ => return Err(format!("neznámá úprava {op}")),
        }
        Ok(())
    }

    fn free(&self, doc: &CadDocument, h: Handle, force: bool) -> Result<EntityType, String> {
        let e = doc.get_entity(h).cloned().ok_or("prvek ve výkresu není")?;
        match self.refuse(doc, &e, "geometry", force) {
            Some(reason) => Err(format!("prvek {reason}")),
            None => Ok(e),
        }
    }

    /// Co by se úpravou mohlo potichu poškodit, se raději neupraví.
    fn refuse(&self, doc: &CadDocument, e: &EntityType, op: &str, force: bool) -> Option<&'static str> {
        let c = e.common();
        if !force && doc.layers.iter().any(|l| l.name == c.layer && l.flags.locked) {
            return Some("je v zamčené hladině");
        }
        if matches!(op, "layer" | "props") {
            return None;
        }
        if self.bim_of(e).is_some() {
            return Some("má BIM vlastnosti, měnit jde jen hladina a vzhled");
        }
        if op == "delete" {
            return matches!(e, EntityType::Viewport(_)).then_some("je výřez listu");
        }
        if is_body(e) {
            return Some("je 3D těleso");
        }
        // Popisek s více měřítky má v sobě pro každé měřítko další kopii textu i polohy.
        if annotative(doc, e) && (op != "settext" || matches!(e, EntityType::MultiLeader(_))) {
            return Some("je popisek s více měřítky");
        }
        if op == "settext" {
            return None;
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
            _ => Some("je druh prvku, který zatím takhle upravit neumím"),
        }
    }

    /// Body, za které se dá prvek chytit: `[[x, y], …]`.
    pub fn grip_points(&self, h: Handle) -> Vec<[f64; 2]> {
        let Some(doc) = &self.doc else { return vec![] };
        let Some(e) = doc.get_entity(h) else { return vec![] };
        if self.refuse(doc, e, "geometry", false).is_some() {
            return vec![];
        }
        let p = |v: &Vector3| [v.x, v.y];
        match e {
            EntityType::Line(e) => vec![p(&e.start), p(&e.end)],
            EntityType::LwPolyline(e) if e.normal.z > 0.0 => e.vertices.iter().map(|v| [v.location.x, v.location.y]).collect(),
            EntityType::Circle(e) if e.normal.z > 0.0 => vec![p(&e.center), [e.center.x + e.radius, e.center.y]],
            EntityType::Text(e) => vec![p(&e.insertion_point)],
            EntityType::MText(e) => vec![p(&e.insertion_point)],
            EntityType::Insert(e) if e.normal.z > 0.0 => vec![p(&e.insert_point)],
            EntityType::Point(e) => vec![p(&e.location)],
            _ => vec![],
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
pub(crate) fn fresh(mut e: EntityType) -> EntityType {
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
