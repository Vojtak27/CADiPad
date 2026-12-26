//! Změna obsahu odstavcového textu se zachováním formátovacích značek.

use std::ops::Range;

/// Viditelný text a u každého znaku jeho rozsah v zápisu MTEXT.
/// Zlomek (`\S…;`) se v textu objeví jako jeden znak U+FFFC, nedá se měnit po částech.
pub fn plain(raw: &str) -> (String, Vec<Range<usize>>) {
    let b: Vec<(usize, char)> = raw.char_indices().collect();
    let at = |i: usize| b.get(i).map_or(raw.len(), |x| x.0);
    let (mut text, mut spans) = (String::new(), Vec::new());
    let mut i = 0;
    while i < b.len() {
        let c = b[i].1;
        let start = i;
        let mut push = |ch: char, n: usize| {
            text.push(ch);
            spans.push(at(start)..at(start + n));
            i = start + n;
        };
        match c {
            '{' | '}' => i = start + 1,
            '\r' | '\n' => push('\n', 1),
            '\\' => match b.get(start + 1).map(|x| x.1) {
                Some('P' | 'N' | 'X') => push('\n', 2),
                Some('~') => push('\u{a0}', 2),
                Some(e @ ('\\' | '{' | '}')) => push(e, 2),
                Some('U') if b.get(start + 2).map(|x| x.1) == Some('+') => {
                    let code: String = b.iter().skip(start + 3).take(4).map(|x| x.1).collect();
                    match u32::from_str_radix(&code, 16).ok().and_then(char::from_u32) {
                        Some(ch) if code.len() == 4 => push(ch, 7),
                        _ => push('\\', 1),
                    }
                }
                Some('L' | 'l' | 'O' | 'o' | 'K' | 'k') => i = start + 2,
                Some(k @ ('A' | 'C' | 'c' | 'F' | 'f' | 'H' | 'Q' | 'T' | 'W' | 'p' | 'S')) => {
                    let end = (start + 2..b.len()).find(|&j| b[j].1 == ';' && b[j - 1].1 != '\\').map_or(b.len(), |j| j + 1);
                    if k == 'S' {
                        push('\u{fffc}', end - start);
                    } else {
                        i = end;
                    }
                }
                _ => push('\\', 1),
            },
            _ => push(c, 1),
        }
    }
    (text, spans)
}

pub fn escape(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '\\' | '{' | '}' => {
                out.push('\\');
                out.push(c);
            }
            '\n' => out.push_str("\\P"),
            '\u{a0}' => out.push_str("\\~"),
            '\r' => {}
            _ => out.push(c),
        }
    }
    out
}

/// Vymění znaky `from..to` viditelného textu. Značky mezi nimi zůstanou za novým textem.
fn splice(raw: &str, spans: &[Range<usize>], from: usize, to: usize, new: &str) -> String {
    if spans.is_empty() || from >= spans.len() {
        return format!("{raw}{}", escape(new));
    }
    let start = spans[from].start;
    if to <= from {
        return format!("{}{}{}", &raw[..start], escape(new), &raw[start..]);
    }
    let mut out = format!("{}{}", &raw[..start], escape(new));
    for w in from..to - 1 {
        out.push_str(&raw[spans[w].end..spans[w + 1].start]);
    }
    out.push_str(&raw[spans[to - 1].end..]);
    out
}

/// Celý nový obsah, písmo a výška podle prvního znaku.
pub fn set(raw: &str, new: &str) -> String {
    let (_, spans) = plain(raw);
    let n = spans.len();
    splice(raw, &spans, 0, n, new)
}

/// Všechny výskyty `find` v libovolném textu; `None`, když tam není.
pub fn positions(text: &str, find: &str, whole: bool) -> Vec<(usize, usize)> {
    let t: Vec<char> = text.chars().map(space).collect();
    let f: Vec<char> = find.chars().map(space).collect();
    let mut out = Vec::new();
    let mut i = 0;
    while !f.is_empty() && i + f.len() <= t.len() {
        let j = i + f.len();
        let word = |k: Option<&char>| k.is_some_and(|c| c.is_alphanumeric());
        let free = !whole || !(word(i.checked_sub(1).and_then(|k| t.get(k))) && word(f.first())) && !(word(t.get(j)) && word(f.last()));
        if t[i..j] == f[..] && free {
            out.push((i, j));
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

/// Pevná mezera se při hledání bere jako obyčejná.
fn space(c: char) -> char {
    if c == '\u{a0}' { ' ' } else { c }
}

pub fn replace(raw: &str, find: &str, new: &str, whole: bool, formatted: bool) -> Option<(String, usize)> {
    if !formatted {
        let hits = positions(raw, find, whole);
        let chars: Vec<char> = raw.chars().collect();
        let (mut out, mut last) = (String::new(), 0);
        for &(a, b) in &hits {
            out.extend(&chars[last..a]);
            out.push_str(new);
            last = b;
        }
        out.extend(&chars[last..]);
        return (!hits.is_empty()).then_some((out, hits.len()));
    }
    let (text, spans) = plain(raw);
    let hits = positions(&text, find, whole);
    let mut out = raw.to_string();
    for &(a, b) in hits.iter().rev() {
        out = splice(&out, &spans, a, b, new);
    }
    (!hits.is_empty()).then_some((out, hits.len()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_format() {
        assert_eq!(set("{\\fCentury Gothic|b1|i0|c238|p34;02}", "03"), "{\\fCentury Gothic|b1|i0|c238|p34;03}");
        assert_eq!(replace("a \\H2x;Praha 8\\P{\\C1;Karlín}", "praha 8", "x", false, true), None);
        assert_eq!(replace("a \\H2x;Praha 8\\P{\\C1;Karlín}", "8\nKar", "9 Lib", false, true), Some(("a \\H2x;Praha 9 Lib{\\C1;lín}".into(), 1)));
        assert_eq!(plain("SO\\~02.2 \\S1/2; \\\\ x\\U+00B2").0, "SO\u{a0}02.2 \u{fffc} \\ x²");
        assert_eq!(replace("SO 02 a SO 021", "SO 02", "SO 3", true, false).unwrap().0, "SO 3 a SO 021");
        assert_eq!(set("\\pxqc;", "x"), "\\pxqc;x");
    }
}
