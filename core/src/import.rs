//! Přenos bloků a prvků z jiného výkresu včetně hladin, typů čar a stylů textu.

use crate::edit::fresh;
use acadrust::entities::EntityType;
use acadrust::tables::BlockRecord;
use acadrust::types::Handle;
use acadrust::CadDocument;

const DEEP: usize = 24;

fn text_style(to: &mut CadDocument, from: &CadDocument, name: &str) {
    if to.text_styles.contains(name) {
        return;
    }
    if let Some(mut s) = from.text_styles.get(name).cloned() {
        s.handle = to.allocate_handle();
        let _ = to.text_styles.add(s);
    }
}

fn line_type(to: &mut CadDocument, from: &CadDocument, name: &str) -> Option<Handle> {
    if let Some(t) = to.line_types.get(name) {
        return Some(t.handle);
    }
    let mut t = from.line_types.get(name)?.clone();
    for e in &mut t.elements {
        if let Some(c) = &mut e.complex {
            // Značky v typu čáry odkazují na styl textu se souborem SHX.
            let style = from.text_styles.iter().find(|s| s.handle == c.style_handle)?;
            let same = |to: &CadDocument| to.text_styles.iter().find(|s| s.name == style.name && s.font_file.eq_ignore_ascii_case(&style.font_file)).map(|s| s.handle);
            c.style_handle = match same(to) {
                Some(h) => h,
                None => {
                    let mut s = style.clone();
                    s.handle = to.allocate_handle();
                    let h = s.handle;
                    to.text_styles.add_allow_duplicate(s);
                    h
                }
            };
        }
    }
    t.handle = to.allocate_handle();
    t.xref_block_record_handle = Handle::NULL;
    let h = t.handle;
    to.line_types.add(t).ok()?;
    Some(h)
}

fn layer(to: &mut CadDocument, from: &CadDocument, name: &str) -> Option<Handle> {
    if let Some(l) = to.layers.get(name) {
        return Some(l.handle);
    }
    let mut l = from.layers.get(name)?.clone();
    if line_type(to, from, &l.line_type).is_none() {
        l.line_type = "Continuous".into();
    }
    let zero = to.layers.get("0");
    l.material = zero.map_or(Handle::NULL, |z| z.material);
    l.plotstyle_handle = zero.map_or(Handle::NULL, |z| z.plotstyle_handle);
    l.handle = to.allocate_handle();
    let h = l.handle;
    to.layers.add(l).ok()?;
    Some(h)
}

/// Kopie prvku připravená pro `to`; `None`, když tenhle druh přenést neumíme.
pub fn entity(to: &mut CadDocument, from: &CadDocument, e: &EntityType, depth: usize) -> Result<Option<EntityType>, String> {
    if depth > DEEP {
        return Err("bloky jsou do sebe vložené příliš hluboko".into());
    }
    let can = matches!(
        e,
        EntityType::Line(_) | EntityType::Circle(_) | EntityType::Arc(_) | EntityType::Ellipse(_) | EntityType::LwPolyline(_) | EntityType::Polyline2D(_)
            | EntityType::Polyline3D(_) | EntityType::Spline(_) | EntityType::Point(_) | EntityType::Solid(_) | EntityType::Text(_) | EntityType::MText(_)
            | EntityType::Insert(_) | EntityType::Hatch(_) | EntityType::AttributeDefinition(_)
    );
    if !can {
        return Ok(None);
    }
    let mut e = fresh(e.clone());
    match &mut e {
        EntityType::Text(t) => text_style(to, from, &t.style),
        EntityType::MText(t) => {
            // Popisek podle měřítka se přenese v té velikosti, jakou má teď.
            t.is_annotative = false;
            text_style(to, from, &t.style);
        }
        EntityType::AttributeDefinition(d) => {
            text_style(to, from, &d.text_style);
            if let Some(m) = &mut d.embedded_mtext {
                m.common.handle = Handle::NULL;
                m.common.raw_record = None;
            }
        }
        EntityType::Hatch(h) => {
            h.is_associative = false;
            h.paths.iter_mut().for_each(|p| p.boundary_handles.clear());
        }
        EntityType::Insert(i) => {
            let Some(r) = from.block_records.get(&i.block_name) else { return Ok(None) };
            if r.flags.is_xref || r.name.starts_with("*D") {
                return Ok(None);
            }
            // Bezejmenný blok (upravený dynamický) dostane vlastní jméno, ať se nesplete s cizím.
            let name = if r.name.starts_with('*') { format!("import_{}", r.name.trim_start_matches('*')) } else { r.name.clone() };
            if to.block_records.get(&name).is_none() {
                copy_block(to, from, &r.name.clone(), &name, depth + 1)?;
            }
            i.block_name = name;
            for a in &mut i.attributes {
                text_style(to, from, &a.text_style);
                a.attdef_handle = Handle::NULL;
                let n = a.common.layer.clone();
                a.common.layer_handle = layer(to, from, &n);
            }
        }
        _ => {}
    }
    let c = e.common_mut();
    c.layer_handle = layer(to, from, &c.layer);
    let special = c.linetype.is_empty() || c.linetype.eq_ignore_ascii_case("bylayer") || c.linetype.eq_ignore_ascii_case("byblock");
    if !special {
        c.linetype_handle = line_type(to, from, &c.linetype);
        if c.linetype_handle.is_none() {
            c.linetype = "ByLayer".into();
        }
    } else {
        c.linetype_handle = None;
    }
    c.owner_handle = Handle::NULL;
    c.entity_mode = None;
    c.extended_data = Default::default();
    c.color_book_handle = None;
    (c.full_visual_style_handle, c.face_visual_style_handle, c.edge_visual_style_handle) = (None, None, None);
    (c.material_flags, c.material_handle, c.plotstyle_flags, c.plotstyle_handle) = (0, None, 0, None);
    Ok(Some(e))
}

fn copy_block(to: &mut CadDocument, from: &CadDocument, name: &str, as_name: &str, depth: usize) -> Result<Handle, String> {
    let src = from.block_records.get(name).ok_or(format!("blok {name} ve zdrojovém výkresu není"))?.clone();
    let handle = match to.block_records.get(as_name).map(|r| (r.handle, r.entity_handles.clone())) {
        Some((h, old)) => {
            to.remove_entities(old);
            h
        }
        None => {
            let mut r = BlockRecord::new(as_name);
            r.handle = to.allocate_handle();
            r.block_entity_handle = to.allocate_handle();
            r.block_end_handle = to.allocate_handle();
            let h = r.handle;
            to.block_records.add(r).map_err(|e| e.to_string())?;
            h
        }
    };
    let mut attributes = false;
    let mut lost = 0;
    for h in &src.entity_handles {
        let Some(e) = from.get_entity(*h) else { continue };
        match entity(to, from, e, depth)? {
            Some(mut e) => {
                attributes |= matches!(e, EntityType::AttributeDefinition(_));
                e.common_mut().owner_handle = handle;
                to.add_entity(e).map_err(|e| e.to_string())?;
            }
            None => lost += 1,
        }
    }
    if lost > 0 {
        return Err(format!("blok {name} obsahuje {lost} prvků, které přenést neumím"));
    }
    if let Some(r) = to.block_records.iter_mut().find(|r| r.handle == handle) {
        r.base_point = src.base_point;
        r.units = src.units;
        r.explodable = src.explodable;
        r.scale_uniformly = src.scale_uniformly;
        r.description = src.description;
        r.flags.has_attributes = attributes;
    }
    Ok(handle)
}

/// Přenese definici bloku; s `overwrite` nahradí stejnojmennou a tím i všechna její vložení.
pub fn block(to: &mut CadDocument, from: &CadDocument, name: &str, as_name: &str, overwrite: bool) -> Result<Handle, String> {
    if as_name.is_empty() || as_name.starts_with('*') {
        return Err("chybí název bloku".into());
    }
    if to.block_records.contains(as_name) && !overwrite {
        return Err(format!("blok {as_name} už ve výkresu je, přepsat ho jde s overwrite"));
    }
    copy_block(to, from, name, as_name, 0)
}
