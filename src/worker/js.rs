//! The small parts of JavaScript's semantics the worker's output depends on: strings as
//! UTF-16 code units (so `.slice()` can cut a surrogate pair the way JS does), `\s`,
//! `String()` and `Number()` conversions, and `JSON.stringify`.

use serde_json::Value;

/// A JS string: UTF-16 code units, possibly with lone surrogates.
pub type JsStr = Vec<u16>;

pub fn js(s: &str) -> JsStr {
    s.encode_utf16().collect()
}

/// For text that is only matched against ASCII patterns: lone surrogates become U+FFFD.
pub fn lossy(s: &[u16]) -> String {
    String::from_utf16_lossy(s)
}

/// JS `\s` (WhiteSpace and LineTerminator), which is also what `trim()` removes.
pub fn is_ws(c: u16) -> bool {
    matches!(
        c,
        0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff
    )
}

/// What `.` does not match in a non-dotAll regex.
pub fn is_line_terminator(c: u16) -> bool {
    matches!(c, 0x0a | 0x0d | 0x2028 | 0x2029)
}

pub fn trim(s: &[u16]) -> &[u16] {
    let start = s.iter().position(|&c| !is_ws(c)).unwrap_or(s.len());
    let end = s.iter().rposition(|&c| !is_ws(c)).map_or(start, |i| i + 1);
    &s[start..end]
}

/// `s.slice(0, max)`
pub fn head(s: &[u16], max: usize) -> &[u16] {
    &s[..s.len().min(max)]
}

/// `s.toLowerCase()`, keeping lone surrogates as they are.
pub fn to_lower(s: &[u16]) -> JsStr {
    let mut out = JsStr::with_capacity(s.len());
    let mut run = String::new();
    for r in char::decode_utf16(s.iter().copied()) {
        match r {
            Ok(c) => run.push(c),
            Err(e) => {
                out.extend(run.to_lowercase().encode_utf16());
                run.clear();
                out.push(e.unpaired_surrogate());
            }
        }
    }
    out.extend(run.to_lowercase().encode_utf16());
    out
}

pub fn contains(hay: &[u16], needle: &[u16]) -> bool {
    needle.is_empty() || hay.windows(needle.len()).any(|w| w == needle)
}

/// ASCII-only case-insensitive search, as a JS `/…/i` regex of ASCII letters behaves.
pub fn contains_ascii_ci(hay: &[u16], needle: &str) -> bool {
    let n: Vec<u16> = needle.bytes().map(|b| b.to_ascii_lowercase() as u16).collect();
    hay.windows(n.len())
        .any(|w| w.iter().zip(&n).all(|(&a, &b)| ascii_lower(a) == b))
}

pub fn ascii_lower(c: u16) -> u16 {
    if (b'A' as u16..=b'Z' as u16).contains(&c) {
        c + 32
    } else {
        c
    }
}

/// JS truthiness of a property value (`None` is `undefined`).
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

/// `String(v)` for a value that came from `JSON.parse`.
pub fn to_string(v: &Value) -> JsStr {
    match v {
        Value::Null => js("null"),
        Value::Bool(b) => js(if *b { "true" } else { "false" }),
        Value::Number(n) => js(&number_to_string(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => js(s),
        Value::Array(items) => {
            let mut out = JsStr::new();
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b',' as u16);
                }
                if !item.is_null() {
                    out.extend(to_string(item));
                }
            }
            out
        }
        Value::Object(_) => js("[object Object]"),
    }
}

/// `String(n)` for a number.
pub fn number_to_string(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n.is_infinite() {
        return if n > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if n == 0.0 {
        return "0".into();
    }
    ryu_js::Buffer::new().format_finite(n).to_string()
}

/// `Number(s)` for a string.
pub fn string_to_number(s: &[u16]) -> f64 {
    let t = trim(s);
    if t.is_empty() {
        return 0.0;
    }
    if t.iter().any(|&c| c > 0x7f) {
        return f64::NAN;
    }
    let t: String = t.iter().map(|&c| c as u8 as char).collect();
    let radix = |prefix: &str, radix: u32| -> Option<f64> {
        let rest = t
            .strip_prefix(prefix)
            .or_else(|| t.strip_prefix(&prefix.to_ascii_uppercase()))?;
        if rest.is_empty() {
            return Some(f64::NAN);
        }
        let mut v = 0f64;
        for ch in rest.chars() {
            v = v * radix as f64 + ch.to_digit(radix)? as f64;
        }
        Some(v)
    };
    for (prefix, r) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if t.len() >= 2 && t[..2].eq_ignore_ascii_case(prefix) {
            return radix(prefix, r).unwrap_or(f64::NAN);
        }
    }
    let (sign, body) = match t.as_bytes()[0] {
        b'+' => (1.0, &t[1..]),
        b'-' => (-1.0, &t[1..]),
        _ => (1.0, &t[..]),
    };
    if body == "Infinity" {
        return sign * f64::INFINITY;
    }
    // StrUnsignedDecimalLiteral: digits [. digits] | . digits, then an optional exponent
    let b = body.as_bytes();
    let mut i = 0;
    let int_digits = b.iter().take_while(|c| c.is_ascii_digit()).count();
    i += int_digits;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        frac_digits = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        i += frac_digits;
    }
    if int_digits + frac_digits == 0 {
        return f64::NAN;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let exp_digits = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
        if exp_digits == 0 {
            return f64::NAN;
        }
        i += exp_digits;
    }
    if i != b.len() {
        return f64::NAN;
    }
    let mut lit = body.to_string();
    if lit.starts_with('.') {
        lit.insert(0, '0');
    }
    sign * lit
        .replace(".e", ".0e")
        .replace(".E", ".0E")
        .parse::<f64>()
        .unwrap_or(f64::NAN)
}

/// `Math.round`
pub fn round(x: f64) -> f64 {
    if !x.is_finite() {
        return x;
    }
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}

/// `String.fromCodePoint(n)`; `None` where JS throws a RangeError.
pub fn from_code_point(n: f64, out: &mut JsStr) -> Option<()> {
    if !(0.0..=1_114_111.0).contains(&n) || n.fract() != 0.0 {
        return None;
    }
    let cp = n as u32;
    if cp >= 0x10000 {
        let v = cp - 0x10000;
        out.push(0xd800 + (v >> 10) as u16);
        out.push(0xdc00 + (v & 0x3ff) as u16);
    } else {
        out.push(cp as u16);
    }
    Some(())
}

// ---------- JSON.stringify ----------

/// A value the worker serialises with `JSON.stringify`.
pub enum Json {
    Null,
    Str(JsStr),
    /// A value passed through unchanged from an upstream feed
    Raw(Value),
    Obj(Vec<(&'static str, Json)>),
    Arr(Vec<Json>),
}

impl Json {
    pub fn str(s: &str) -> Json {
        Json::Str(js(s))
    }

    pub fn opt(s: Option<String>) -> Json {
        s.map_or(Json::Null, |s| Json::str(&s))
    }

    pub fn stringify(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }

    fn write(&self, out: &mut String) {
        match self {
            Json::Null => out.push_str("null"),
            Json::Str(s) => write_str(out, s),
            Json::Raw(v) => write_value(out, v),
            Json::Obj(fields) => {
                out.push('{');
                for (i, (k, v)) in fields.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_str(out, &js(k));
                    out.push(':');
                    v.write(out);
                }
                out.push('}');
            }
            Json::Arr(items) => {
                out.push('[');
                for (i, v) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    v.write(out);
                }
                out.push(']');
            }
        }
    }
}

fn write_str(out: &mut String, s: &[u16]) {
    out.push('"');
    for r in char::decode_utf16(s.iter().copied()) {
        match r {
            Ok('"') => out.push_str("\\\""),
            Ok('\\') => out.push_str("\\\\"),
            Ok('\u{8}') => out.push_str("\\b"),
            Ok('\u{c}') => out.push_str("\\f"),
            Ok('\n') => out.push_str("\\n"),
            Ok('\r') => out.push_str("\\r"),
            Ok('\t') => out.push_str("\\t"),
            Ok(c) if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            Ok(c) => out.push(c),
            Err(e) => out.push_str(&format!("\\u{:04x}", e.unpaired_surrogate())),
        }
    }
    out.push('"');
}

fn write_value(out: &mut String, v: &Value) {
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            out.push_str(&if f.is_finite() {
                number_to_string(f)
            } else {
                "null".into()
            });
        }
        Value::String(s) => write_str(out, &js(s)),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_value(out, item);
            }
            out.push(']');
        }
        Value::Object(map) => {
            // JS orders integer-like keys first, ascending, then the rest as inserted
            let index = |k: &str| -> Option<u32> {
                let n: u32 = k.parse().ok()?;
                (n.to_string() == k && n != u32::MAX).then_some(n)
            };
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by_key(|k| index(k).map_or((1, 0), |n| (0, n)));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_str(out, &js(k));
                out.push(':');
                write_value(out, &map[*k]);
            }
            out.push('}');
        }
    }
}
