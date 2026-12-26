//! Čtení negrafických vlastností, které BricsCAD ukládá do objektů `BimDb*`.
//!
//! Objekt má datový proud (typy a čísla) a proud textů. Každá vlastnost je
//! klíč v proudu textů a typ (1 bajt) v datovém proudu; textová hodnota leží
//! hned za klíčem, číslo v datovém proudu a pole mají typ prvku a počet.

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Text(String),
    Int(i32),
    Real(f64),
    List(Vec<Value>),
}

#[derive(Debug, Clone)]
pub struct BimData {
    pub class: String,
    pub props: Vec<(String, Value)>,
    /// Všechny vlastnosti se přečetly až do konce záznamu.
    pub complete: bool,
}

struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Bits<'_> {
    fn len(&self) -> usize {
        self.data.len() * 8
    }
    fn bits(&mut self, n: usize) -> Option<u32> {
        if self.pos + n > self.len() {
            return None;
        }
        let mut v = 0;
        for _ in 0..n {
            v = (v << 1) | u32::from(self.data[self.pos / 8] >> (7 - self.pos % 8) & 1);
            self.pos += 1;
        }
        Some(v)
    }
    fn byte(&mut self) -> Option<u8> {
        self.bits(8).map(|v| v as u8)
    }
    fn short(&mut self) -> Option<usize> {
        Some(match self.bits(2)? {
            0 => usize::from(u16::from_le_bytes([self.byte()?, self.byte()?])),
            1 => usize::from(self.byte()?),
            2 => 0,
            _ => 256,
        })
    }
    fn long(&mut self) -> Option<i32> {
        match self.bits(2)? {
            0 => Some(i32::from_le_bytes([self.byte()?, self.byte()?, self.byte()?, self.byte()?])),
            1 => Some(i32::from(self.byte()?)),
            2 => Some(0),
            _ => None,
        }
    }
    fn double(&mut self) -> Option<f64> {
        match self.bits(2)? {
            0 => {
                let mut b = [0; 8];
                for x in &mut b {
                    *x = self.byte()?;
                }
                Some(f64::from_le_bytes(b))
            }
            1 => Some(1.0),
            2 => Some(0.0),
            _ => None,
        }
    }
    fn text(&mut self) -> Option<String> {
        let n = self.short()?;
        if n > 100_000 || self.pos + n * 16 > self.len() {
            return None;
        }
        let units: Option<Vec<u16>> =
            (0..n).map(|_| Some(u16::from_le_bytes([self.byte()?, self.byte()?]))).collect();
        String::from_utf16(&units?).ok()
    }
}

/// Bitová pozice textu `BimDbData` (včetně délky před ním).
fn text_start(data: &[u8]) -> Option<usize> {
    let len = data.len() * 8;
    (0..len.saturating_sub(154)).find(|&pos| {
        let mut b = Bits { data, pos };
        b.bits(2) == Some(1) && b.byte() == Some(9) && b.byte() == Some(b'B') && {
            b.pos = pos;
            b.text().as_deref() == Some("BimDbData")
        }
    })
}

pub fn parse(data: &[u8]) -> Option<BimData> {
    let start = text_start(data)?;
    let mut s = Bits { data, pos: start };
    let mut texts = Vec::new();
    while let Some(t) = s.text() {
        if t.chars().any(|c| (c as u32) < 32 && !matches!(c, '\r' | '\n' | '\t')) {
            break;
        }
        texts.push(t);
    }
    let classes = texts.iter().take_while(|t| t.starts_with("BimDb")).count();
    let class = texts[..classes].last().cloned().unwrap_or_default();

    // Počet vlastností stojí těsně před prvním typem; správná pozice je ta,
    // ze které záznam vyjde přesně na začátek proudu textů.
    for pos in 40..start.min(400) {
        let mut d = Bits { data, pos };
        if d.bits(2) != Some(1) {
            continue;
        }
        let count = usize::from(d.byte()?);
        if count == 0 || count > texts.len() {
            continue;
        }
        let mut it = texts[classes..].iter();
        let props = (0..count)
            .map(|_| {
                let key = it.next()?.clone();
                let tag = d.byte()?;
                Some((key, value(tag, &mut d, &mut it, true)?))
            })
            .collect::<Option<Vec<_>>>();
        if let Some(props) = props {
            if d.pos <= start && start - d.pos <= 4 && it.len() <= 2 {
                return Some(BimData { class, props, complete: true });
            }
        }
    }
    // Neznámá skladba: přiznat neúplnost, vrátit jen texty.
    let props = texts[classes..].iter().enumerate().map(|(i, t)| (format!("text {}", i + 1), Value::Text(t.clone()))).collect();
    Some(BimData { class, props, complete: false })
}

fn value<'a>(tag: u8, d: &mut Bits<'_>, texts: &mut impl Iterator<Item = &'a String>, list: bool) -> Option<Value> {
    Some(match tag {
        1 | 3 => Value::Int(d.long()?),
        2 => Value::Text(texts.next()?.clone()),
        4 => Value::Real(d.double()?),
        9 if list => {
            let tag = d.byte()?;
            let n = d.long()?;
            Value::List((0..n).map(|_| value(tag, d, texts, false)).collect::<Option<_>>()?)
        }
        _ => return None,
    })
}
