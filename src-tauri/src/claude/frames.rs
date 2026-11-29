//! Account frame files (`<config>/usage-band/frames/<account uuid>.json`, shape `{label,color,side,at}`).
//! Shared with usage-band, which reads them and writes them through `/usage-band frame`. Mirrors
//! `hooks/account.ts` (PALETTE, parseColor, parseFrameFile, mix). Pure over paths; `now_ms` comes in.
use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};

pub const PALETTE: [(&str, &str); 9] = [
    ("blue", "#2563eb"),
    ("green", "#16a34a"),
    ("orange", "#ea580c"),
    ("red", "#dc2626"),
    ("purple", "#9333ea"),
    ("pink", "#db2777"),
    ("teal", "#0d9488"),
    ("yellow", "#ca8a04"),
    ("gray", "#6b7280"),
];
const MAX_LABEL_UNITS: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Off,
    Left,
    Right,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Frame {
    pub label: String,
    /// `#rrggbb`, lower case.
    pub color: String,
    pub side: Side,
    /// The label strip's shade: `strip_shade(color)`.
    pub solid: String,
}

#[derive(Debug, PartialEq)]
pub enum FrameError {
    BadColor,
    BadLabel,
    Io(String),
}

pub fn frame_path(config: &Path, uuid: &str) -> PathBuf {
    config
        .join("usage-band")
        .join("frames")
        .join(format!("{uuid}.json"))
}

/// A palette name or `#rrggbb`, trimmed and lower-cased; `None` otherwise.
pub fn parse_color(s: &str) -> Option<String> {
    let t = s.trim().to_lowercase();
    if let Some((_, hex)) = PALETTE.iter().find(|(n, _)| *n == t) {
        return Some((*hex).to_string());
    }
    let digits = t.strip_prefix('#')?;
    (digits.len() == 6 && digits.bytes().all(|c| c.is_ascii_hexdigit())).then_some(t)
}

/// At most 16 UTF-16 units (what JS `length` counts), and no `:`, `,` or control character (U+0000 to U+001F).
pub fn label_ok(label: &str) -> bool {
    label.encode_utf16().count() <= MAX_LABEL_UNITS
        && !label.chars().any(|c| c == ':' || c == ',' || c < ' ')
}

/// 80% of the color over black, rounded like JS (account.ts `mix(color, 80, '#000000')`).
pub fn strip_shade(color: &str) -> String {
    let ch = |i: usize| {
        color
            .get(1 + 2 * i..3 + 2 * i)
            .and_then(|h| u32::from_str_radix(h, 16).ok())
            .unwrap_or(0)
    };
    // 80% of an integer channel is never a half, so this equals JS Math.round.
    let hex: String = (0..3)
        .map(|i| format!("{:02x}", (ch(i) * 80 + 50) / 100))
        .collect();
    format!("#{hex}")
}

fn frame(label: &str, color: &str, side: Side) -> Frame {
    Frame {
        label: label.to_string(),
        color: color.to_string(),
        side: if label.is_empty() { Side::Off } else { side },
        solid: strip_shade(color),
    }
}

/// `None` unless the text is a valid frame file (anyone may edit it). A label-less frame has side `off`.
pub fn from_text(text: &str) -> Option<Frame> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let color = parse_color(v.get("color")?.as_str()?)?;
    let side = match v.get("side")?.as_str()? {
        "left" => Side::Left,
        "right" => Side::Right,
        "off" => Side::Off,
        _ => return None,
    };
    let label = v.get("label")?.as_str()?;
    label_ok(label).then(|| frame(label, &color, side))
}

/// Reading never creates or changes a file: see `seed`.
pub fn read(path: &Path) -> Option<Frame> {
    from_text(&std::fs::read_to_string(path).ok()?)
}

/// Atomic: writes a unique temp file next to the target, then renames over it (the temp file is removed when
/// the rename fails). Creates the folder. Refuses a label or color that usage-band would not read.
pub fn write(path: &Path, label: &str, color: &str, side: Side, now_ms: i64) -> io::Result<()> {
    if !label_ok(label) || parse_color(color).as_deref() != Some(color) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "bad frame label or color",
        ));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let body = serde_json::json!({"label": label, "color": color, "side": side, "at": now_ms});
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".{}-{nanos}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, body.to_string())?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Explicit seeding of a missing frame from the account's name and color. Writes only when no file exists
/// (an invalid file is left for its owner to fix). Returns the frame it wrote, `None` when it wrote nothing.
pub fn seed(
    path: &Path,
    name: &str,
    color: &str,
    side: Side,
    now_ms: i64,
) -> io::Result<Option<Frame>> {
    if std::fs::symlink_metadata(path).is_ok() {
        return Ok(None);
    }
    let mut label = String::new();
    let mut units = 0;
    for c in name
        .to_uppercase()
        .chars()
        .filter(|c| *c != ':' && *c != ',' && *c >= ' ')
    {
        units += c.len_utf16();
        if units > MAX_LABEL_UNITS {
            break;
        }
        label.push(c);
    }
    let color = parse_color(color).unwrap_or_else(|| "#6b7280".to_string());
    let side = if side == Side::Off { Side::Right } else { side };
    write(path, &label, &color, side, now_ms)?;
    Ok(Some(frame(&label, &color, side)))
}

/// Sets the color, and the label when given (`None` keeps the old one). The side stays as the file has it;
/// the first label of a label-less (or missing) frame turns the strip on at the right.
pub fn set(
    path: &Path,
    color: &str,
    label: Option<&str>,
    now_ms: i64,
) -> Result<Frame, FrameError> {
    let color = parse_color(color).ok_or(FrameError::BadColor)?;
    let old = read(path);
    let old_label = old.as_ref().map_or("", |f| f.label.as_str());
    let new = label.unwrap_or(old_label);
    if !label_ok(new) {
        return Err(FrameError::BadLabel);
    }
    let side = match &old {
        Some(f) if !f.label.is_empty() || new.is_empty() => f.side,
        _ => Side::Right,
    };
    write(path, new, &color, side, now_ms).map_err(|e| FrameError::Io(e.to_string()))?;
    Ok(frame(new, &color, side))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::testutil::{parity, read as read_json, tmp};
    use serde_json::{json, Value};

    #[test]
    fn palette_and_strip_shade_match_the_parity_fixture() {
        let fx = &parity()["frames"];
        let want = fx["palette"].as_object().unwrap();
        assert_eq!(want.len(), 9);
        for (name, hex) in PALETTE {
            assert_eq!(want[name], hex, "{name}");
            assert_eq!(parse_color(name).as_deref(), Some(hex));
            assert_eq!(parse_color(&name.to_uppercase()).as_deref(), Some(hex));
        }
        for s in fx["strip"].as_array().unwrap() {
            assert_eq!(
                strip_shade(s["color"].as_str().unwrap()),
                s["solid"],
                "{}",
                s["color"]
            );
        }
    }

    #[test]
    fn colors_that_are_not_in_the_palette_or_hex_are_refused() {
        assert_eq!(parse_color(" #ABCDEF ").as_deref(), Some("#abcdef"));
        for bad in ["#abc", "#abcdeg", "mauve", "toString", "", "#abcdef0"] {
            assert_eq!(parse_color(bad), None, "{bad}");
        }
    }

    #[test]
    fn frame_files_match_the_parity_fixture() {
        for f in parity()["frames"]["files"].as_array().unwrap() {
            let text = f["text"].as_str().unwrap();
            let got = from_text(text).map(
                |g| json!({"label": g.label, "color": g.color, "solid": g.solid, "side": g.side}),
            );
            assert_eq!(got.unwrap_or(Value::Null), f["parsed"], "{text}");
        }
    }

    #[test]
    fn labels_count_utf16_units_so_an_emoji_costs_two() {
        assert!(label_ok(&"😀".repeat(8)), "8 emoji = 16 units");
        assert!(!label_ok(&"😀".repeat(9)), "9 emoji = 18 units");
        assert!(label_ok(&format!("{}ab", "😀".repeat(7))));
        assert!(!label_ok(&format!("{}abc", "😀".repeat(7))));
        assert!(label_ok("é日本語") && label_ok(""));
        for bad in ["A:B", "A,B", "tab\t", "nul\u{1}", "new\nline", "x\u{1f}"] {
            assert!(!label_ok(bad), "{bad:?}");
        }
        assert!(
            label_ok("del\u{7f}"),
            "only U+0000 to U+001F are control characters here"
        );
    }

    #[test]
    fn write_then_read_roundtrips_an_emoji_label_with_the_file_shape() {
        let t = tmp();
        let p = frame_path(t.path(), "uuid-a");
        write(&p, "😀 HOME", "#16a34a", Side::Left, 1234).unwrap();
        assert_eq!(
            read_json(&p),
            json!({"label": "😀 HOME", "color": "#16a34a", "side": "left", "at": 1234})
        );
        let f = read(&p).unwrap();
        assert_eq!((f.label.as_str(), f.side), ("😀 HOME", Side::Left));
        assert_eq!(f.solid, strip_shade("#16a34a"));
        // Atomic: no temp file is left, and a second write replaces the first.
        write(&p, "B", "#dc2626", Side::Right, 2).unwrap();
        assert_eq!(read(&p).unwrap().color, "#dc2626");
        let names: Vec<_> = std::fs::read_dir(p.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["uuid-a.json"]);
    }

    #[test]
    fn reading_a_missing_or_invalid_frame_never_writes() {
        let t = tmp();
        let p = frame_path(t.path(), "uuid-a");
        assert_eq!(read(&p), None);
        assert!(
            !t.path().join("usage-band").exists(),
            "a read creates nothing"
        );
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        let bad = r##"{"label":"A:B","color":"#16a34a","side":"left"}"##;
        std::fs::write(&p, bad).unwrap();
        assert_eq!(read(&p), None);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), bad);
    }

    #[test]
    fn seeding_is_explicit_writes_once_and_never_overwrites() {
        let t = tmp();
        let p = frame_path(t.path(), "uuid-a");
        let f = seed(&p, "Personal", "blue", Side::Left, 7)
            .unwrap()
            .unwrap();
        assert_eq!(
            (f.label.as_str(), f.color.as_str(), f.side),
            ("PERSONAL", "#2563eb", Side::Left)
        );
        assert_eq!(read_json(&p)["at"], 7);
        // A valid file stays.
        assert_eq!(seed(&p, "Other", "red", Side::Right, 8).unwrap(), None);
        assert_eq!(read(&p).unwrap().label, "PERSONAL");
        // An invalid file stays too, for its owner to fix.
        std::fs::write(&p, "{").unwrap();
        assert_eq!(seed(&p, "Other", "red", Side::Right, 9).unwrap(), None);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{");
    }

    #[test]
    fn a_seeded_label_drops_bad_characters_and_fits_16_units() {
        let t = tmp();
        let long = format!("a:b,c\u{1}{}", "x".repeat(30));
        let f = seed(&frame_path(t.path(), "u1"), &long, "#abcdef", Side::Off, 0)
            .unwrap()
            .unwrap();
        assert_eq!(f.label, format!("ABC{}", "X".repeat(13)));
        assert_eq!(f.side, Side::Right, "off is not a seed side");
        // A cut never splits an emoji.
        let f = seed(
            &frame_path(t.path(), "u2"),
            &"😀".repeat(9),
            "nope",
            Side::Left,
            0,
        )
        .unwrap()
        .unwrap();
        assert_eq!(f.label, "😀".repeat(8));
        assert_eq!(f.color, "#6b7280", "an unknown color seeds gray");
    }

    #[test]
    fn set_keeps_label_and_side_or_refuses() {
        let t = tmp();
        let p = frame_path(t.path(), "uuid-a");
        write(&p, "HOME", "#16a34a", Side::Left, 1).unwrap();
        // --frame without a label keeps label and side.
        let f = set(&p, "orange", None, 2).unwrap();
        assert_eq!(
            (f.label.as_str(), f.color.as_str(), f.side),
            ("HOME", "#ea580c", Side::Left)
        );
        // With a label: label and color change, the side stays.
        set(&p, "#ABCDEF", Some("WORK"), 3).unwrap();
        let j = read_json(&p);
        assert_eq!(
            (j["label"].clone(), j["color"].clone(), j["side"].clone()),
            (json!("WORK"), json!("#abcdef"), json!("left"))
        );
        // Bad color or label is refused and the file is untouched.
        assert_eq!(set(&p, "mauve", None, 4), Err(FrameError::BadColor));
        assert_eq!(set(&p, "red", Some("A:B"), 4), Err(FrameError::BadLabel));
        assert_eq!(
            set(&p, "red", Some(&"x".repeat(17)), 4),
            Err(FrameError::BadLabel)
        );
        assert_eq!(read_json(&p)["color"], "#abcdef");
        // An invalid file is replaced like a missing one: the first label turns the strip on at the right.
        std::fs::write(&p, "{").unwrap();
        set(&p, "blue", Some("NEW"), 5).unwrap();
        assert_eq!(read_json(&p)["side"], "right");
        std::fs::remove_file(&p).unwrap();
        set(&p, "blue", Some("NEW"), 6).unwrap();
        assert_eq!(read(&p).unwrap().side, Side::Right);
    }

    #[test]
    fn write_refuses_a_bad_label_or_color_and_leaves_no_temp_file() {
        let t = tmp();
        let p = frame_path(t.path(), "uuid-a");
        for (l, c) in [
            ("A:B", "#16a34a"),
            ("ok", "mauve"),
            ("ok", "BLUE"),
            ("ok", "#16A34A"),
        ] {
            let e = write(&p, l, c, Side::Left, 1).unwrap_err();
            assert_eq!(e.kind(), io::ErrorKind::InvalidInput, "{l} {c}");
        }
        assert!(!p.exists() && !p.parent().is_some_and(|d| d.exists()));
        // A failed rename (the target is a folder) removes its temp file.
        std::fs::create_dir_all(&p).unwrap();
        assert!(write(&p, "ok", "#16a34a", Side::Left, 1).is_err());
        let left: Vec<_> = std::fs::read_dir(p.parent().unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left.len(), 1, "{left:?}");
    }
}
