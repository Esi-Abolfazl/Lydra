//! Tray icon: which state to show, and its picture. The logo is the gauge: it is built as SVG from the app icon's own
//! shapes, and the Settings previews use the same SVG. The menu's usage rings share its colors.
use crate::claude::limits::{worst_alert, Alert};
use crate::claude::status::AccountStatus;
use crate::tray_menu::Dot;

/// Pixels high, drawn at 2 per point: the 22 pt a menu bar allows.
pub const SIZE: u32 = 44;

/// settings.json `trayIcon`. The first is the default. Settings names each one (`TrayIconPicker.tsx`).
pub const STYLES: [(&str, Style); 3] = [("dragons", Style::Dragons), ("tile", Style::Tile), ("border", Style::Border)];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Style {
    /// One dragon per limit: the tall one fills with the 5-hour limit, the short one with the weekly limits.
    Dragons,
    /// The app icon's tile fills up behind the cut-out dragons.
    Tile,
    /// A border around the dragons closes at 100%.
    Border,
}

impl Style {
    pub fn parse(s: &str) -> Style {
        STYLES.iter().find(|(name, _)| *name == s).unwrap_or(&STYLES[0]).1
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconState {
    /// No readable usage yet.
    Idle,
    Ok,
    Warn,
    Hot,
    /// The last sync failed: a gray logo with a red dot.
    SyncError,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IconChoice {
    pub state: IconState,
    /// 0 to 1: the highest 5-hour usage across all accounts.
    pub five_hour: f32,
    /// 0 to 1: the highest usage of every other limit (7-day, per model) across all accounts.
    pub week: f32,
}

impl IconChoice {
    /// macOS recolors a calm icon to fit the menu bar, which needs an icon without colors of its own.
    pub fn is_template(&self) -> bool {
        cfg!(target_os = "macos") && matches!(self.state, IconState::Idle | IconState::Ok)
    }

    pub fn tooltip(&self) -> String {
        let pct = |f: f32| (f * 100.0).round() as i64;
        let use_line = format!("highest use: 5-hour {}%, weekly {}%", pct(self.five_hour), pct(self.week));
        match self.state {
            IconState::Idle => "Lydra · no usage data yet".into(),
            IconState::SyncError => format!("Lydra · sync failed · {use_line}"),
            _ => format!("Lydra · {use_line}"),
        }
    }
}

pub fn choose(sync_error: bool, accounts: &[AccountStatus]) -> IconChoice {
    let rows: Vec<_> = accounts
        .iter()
        .filter(|a| a.state == "ok")
        .flat_map(|a| &a.limits)
        .collect();
    let highest = |five: bool| {
        rows.iter()
            .filter(|r| (r.kind == "five_hour" || r.kind.starts_with("five_hour_")) == five)
            .map(|r| (r.pct as f32 / 100.0).clamp(0.0, 1.0))
            .fold(0.0, f32::max)
    };
    let state = if sync_error {
        IconState::SyncError
    } else if rows.is_empty() {
        IconState::Idle
    } else {
        match worst_alert(rows.iter().copied()) {
            Some(Alert::Hot) => IconState::Hot,
            Some(Alert::Warn) => IconState::Warn,
            None => IconState::Ok,
        }
    };
    IconChoice { state, five_hour: highest(true), week: highest(false) }
}

const COLOR_OK: &str = "#1a9c61";
const COLOR_WARN: &str = "#f2792b";
const COLOR_HOT: &str = "#e03131";
const COLOR_GRAY: &str = "#8b93a3";
/// Opacity of the part that is not filled yet.
const EMPTY: f32 = 0.3;
/// Below this a non-zero usage would not be visible.
const MIN_LEVEL: f32 = 0.06;

/// The shapes of the app icon, on its 240 grid.
const LOGO: &str = include_str!("../../public/lydra-app-icon.svg");

/// The `d` of the logo path with this id.
fn shape(id: &str) -> &'static str {
    let key = format!("id=\"{id}\" d=\"");
    let at = LOGO.find(&key).expect("the app icon names its shapes") + key.len();
    &LOGO[at..at + LOGO[at..].find('"').expect("a closed path")]
}

fn path(id: &str) -> String {
    format!(r#"<path fill-rule="evenodd" d="{}"/>"#, shape(id))
}

/// `body` in full from the bottom up to `level`, and faint above it. `top` and `bottom` are its edges on the grid.
fn filled(id: &str, body: &str, level: f32, top: f32, bottom: f32) -> String {
    let level = if level <= 0.0 { 0.0 } else { level.clamp(MIN_LEVEL, 1.0) };
    let y = bottom - (bottom - top) * level;
    format!(
        r#"<g opacity="{EMPTY}">{body}</g><clipPath id="{id}"><rect x="-20" y="{y}" width="280" height="{}"/></clipPath><g clip-path="url(#{id})">{body}</g>"#,
        bottom - y
    )
}

/// The icon as SVG. A template or a preview uses only its opacity.
pub fn svg(style: Style, c: IconChoice) -> String {
    let color = match c.state {
        _ if c.is_template() => "#000000",
        IconState::Ok => COLOR_OK,
        IconState::Warn => COLOR_WARN,
        IconState::Hot => COLOR_HOT,
        IconState::Idle | IconState::SyncError => COLOR_GRAY,
    };
    let all = [path("tall"), path("short"), path("wave")].concat();
    // Without a reading there is no gauge: the whole icon in one half tone, so it does not read as 0% used.
    let idle = c.state == IconState::Idle;
    let (five_hour, week) = if idle { (1.0, 1.0) } else { (c.five_hour, c.week) };
    let highest = five_hour.max(week);
    // (body, pixels wide, view box): the logo is 17.5 pt high, the tile and the border 18 pt.
    let (body, w, view) = match style {
        Style::Dragons => (
            path("wave") + &filled("t", &path("tall"), five_hour, 31.0, 168.0) + &filled("s", &path("short"), week, 92.0, 168.0),
            46,
            "-4.2 -0.7 252.4 241.4",
        ),
        Style::Tile => (
            format!(
                r##"<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="240" height="240"><rect width="240" height="240" fill="#fff"/><g fill="#000">{all}</g></mask><g mask="url(#m)">{}</g>"##,
                filled("t", r#"<rect width="240" height="240" rx="66"/>"#, highest, 0.0, 240.0)
            ),
            SIZE,
            "-26.7 -26.7 293.4 293.4",
        ),
        Style::Border => {
            // Clockwise from the top; its length is 4 straight sides of 86 and a circle of radius 66.
            let line = "M120 11 H163 A66 66 0 0 1 229 77 V163 A66 66 0 0 1 163 229 H77 A66 66 0 0 1 11 163 V77 A66 66 0 0 1 77 11 Z";
            let len = 4.0 * 86.0 + std::f32::consts::TAU * 66.0;
            let on = if highest <= 0.0 { 0.0 } else { highest.max(MIN_LEVEL) * len };
            let stroke = format!(r#"<path d="{line}" fill="none" stroke="{color}" stroke-width="22""#);
            (
                format!(
                    r#"{stroke} opacity="{EMPTY}"/>{}<g transform="translate(120 122) scale(.7) translate(-122 -120)">{all}</g>"#,
                    if on > 0.0 { format!(r#"{stroke} stroke-dasharray="{on} {}"/>"#, len + 1.0) } else { String::new() }
                ),
                SIZE,
                "-26.7 -26.7 293.4 293.4",
            )
        }
    };
    let body = if idle {
        format!(r#"<g opacity="0.5">{body}</g>"#)
    } else if c.state == IconState::SyncError {
        format!(
            r##"<mask id="b" maskUnits="userSpaceOnUse" x="-30" y="-30" width="300" height="300"><rect x="-30" y="-30" width="300" height="300" fill="#fff"/><circle cx="38" cy="50" r="52" fill="#000"/></mask><g mask="url(#b)">{body}</g><circle cx="38" cy="50" r="36" fill="{COLOR_HOT}"/>"##
        )
    } else {
        body
    };
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{SIZE}" viewBox="{view}" fill="{color}">{body}</svg>"#)
}

/// One account's usage in the menu: a ring that fills clockwise from the top.
pub fn ring_svg(dot: Dot, pct: u8) -> String {
    let (color, track) = match dot {
        Dot::Ok => (COLOR_OK, EMPTY),
        Dot::Warn => (COLOR_WARN, EMPTY),
        Dot::Hot => (COLOR_HOT, EMPTY),
        Dot::Unknown => (COLOR_GRAY, 0.6),
    };
    let len = std::f32::consts::TAU * 15.0;
    let on = if pct == 0 { 0.0 } else { (pct as f32 / 100.0).clamp(MIN_LEVEL, 1.0) * len };
    let circle = format!(r#"<circle cx="22" cy="22" r="15" fill="none" stroke="{color}" stroke-width="5""#);
    let arc = if on > 0.0 { format!(r#"{circle} stroke-dasharray="{on} {}" transform="rotate(-90 22 22)"/>"#, len + 1.0) } else { String::new() };
    format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{SIZE}" height="{SIZE}">{circle} opacity="{track}"/>{arc}</svg>"#)
}

/// RGBA pixels with their width and height.
pub fn render(svg: &str) -> (Vec<u8>, u32, u32) {
    use resvg::{tiny_skia, usvg};
    let tree = usvg::Tree::from_str(svg, &usvg::Options::default(), &usvg::Resolvers::default()).expect("the icon is valid SVG");
    let (w, h) = (tree.size().width() as u32, tree.size().height() as u32);
    let mut px = tiny_skia::Pixmap::new(w, h).expect("the icon has a size");
    resvg::render(&tree, tiny_skia::Transform::identity(), &mut px.as_mut());
    let rgba = px
        .pixels()
        .iter()
        .flat_map(|p| {
            let c = p.demultiply();
            [c.red(), c.green(), c.blue(), c.alpha()]
        })
        .collect();
    (rgba, w, h)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::frames::Side;
    use crate::claude::limits::LimitRow;
    use crate::claude::status::Source;

    fn row(pct: i64, alert: Option<Alert>) -> LimitRow {
        LimitRow {
            kind: "five_hour".into(),
            label: "5-hour".into(),
            pct,
            resets_at: None,
            left_ms: None,
            mark: None,
            full_in_ms: None,
            alert,
            of_weekly: None,
        }
    }

    fn acct(state: &str, rows: Vec<LimitRow>) -> AccountStatus {
        AccountStatus {
            group: None,
            id: "a".into(),
            name: "A".into(),
            kind: crate::claude::accounts::AccountKind::Claude,
            label: "A".into(),
            color: "#2563eb".into(),
            solid: "#1e4fbc".into(),
            side: Side::Right,
            resolved: true,
            plan: None,
            new_count: 0,
            at: Some(1),
            state: state.into(),
            source: Source::UsageBand,
            is_default: false,
            can_trash_folder: false,
            limits: rows,
            split: None,
            use_next: false,
            running: false,
            other_running: false,
            tasks: vec![],
            same_login: None,
            data_dir: None,
            email: None,
            session_count: None,
        }
    }

    #[test]
    fn no_readable_usage_is_idle() {
        assert_eq!(choose(false, &[]).state, IconState::Idle);
        let a = acct("no_data", vec![]);
        let b = acct("unreadable", vec![row(99, Some(Alert::Hot))]);
        assert_eq!(
            choose(false, &[a, b]),
            IconChoice {
                state: IconState::Idle,
                five_hour: 0.0,
                week: 0.0
            }
        );
    }

    #[test]
    fn each_dragon_shows_its_highest_limit_and_the_color_the_worst_alert() {
        let a = acct("ok", vec![row(22, None)]);
        assert_eq!(
            choose(false, std::slice::from_ref(&a)),
            IconChoice {
                state: IconState::Ok,
                five_hour: 0.22,
                week: 0.0
            }
        );
        let b = acct("ok", vec![row(10, None), row(64, Some(Alert::Warn))]);
        let c = acct("ok", vec![row(90, Some(Alert::Hot))]);
        assert_eq!(
            choose(false, &[a.clone(), b.clone()]).state,
            IconState::Warn
        );
        let all = choose(false, &[a, b, c]);
        assert_eq!((all.state, all.five_hour), (IconState::Hot, 0.9));
        let mut fable = row(64, None);
        fable.kind = "seven_day_fable".into();
        assert_eq!(choose(false, &[acct("ok", vec![row(10, None), fable])]).week, 0.64);
    }

    #[test]
    fn a_sync_error_wins_and_keeps_the_usage() {
        let a = acct("ok", vec![row(90, Some(Alert::Hot))]);
        let c = choose(true, &[a]);
        assert_eq!((c.state, c.five_hour), (IconState::SyncError, 0.9));
    }

    /// Every style must draw every state: a shape the app icon lost, or SVG the library rejects, panics here.
    #[test]
    fn every_style_draws_every_state_and_shows_the_level() {
        for (_, style) in STYLES {
            let draw = |state, f| render(&svg(style, IconChoice { state, five_hour: f, week: f })).0;
            let imgs: Vec<_> = [IconState::Idle, IconState::Ok, IconState::Warn, IconState::Hot, IconState::SyncError].map(|s| draw(s, 0.0)).into();
            for (i, img) in imgs.iter().enumerate() {
                assert!(img.chunks(4).any(|p| p[3] > 60), "{style:?} {i} is empty");
                assert_eq!(img[3], 0, "transparent corner");
                assert!(imgs[i + 1..].iter().all(|o| o != img), "{style:?} {i} looks like another state");
            }
            let ink = |f| draw(IconState::Ok, f).chunks(4).map(|p| p[3] as u64).sum::<u64>();
            assert!(ink(0.0) < ink(0.1) && ink(0.1) < ink(0.5) && ink(0.5) < ink(1.0), "{style:?} fills up");
        }
        for dot in [Dot::Ok, Dot::Warn, Dot::Hot, Dot::Unknown] {
            let ink = |pct| render(&ring_svg(dot, pct)).0.chunks(4).map(|p| p[3] as u64).sum::<u64>();
            assert!(0 < ink(0) && ink(0) < ink(100), "{dot:?} ring fills up");
        }
    }
}
