//! Tray icon: which state to show, and its pixels. Drawn at runtime like Qanary `tray.rs` (no binary assets).
//! The ring fills clockwise from the top with the highest usage of any account, and its color follows the worst alert.
use crate::claude::limits::{worst_alert, Alert};
use crate::claude::status::AccountStatus;
use crate::tray_menu::Dot;

pub const SIZE: u32 = 44;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconState {
    /// No readable usage yet.
    Idle,
    Ok,
    Warn,
    Hot,
    /// The last sync failed: a gray ring with a red "!".
    SyncError,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IconChoice {
    pub state: IconState,
    /// 0 to 1: the highest usage across all accounts.
    pub fraction: f32,
}

pub fn choose(sync_error: bool, accounts: &[AccountStatus]) -> IconChoice {
    let rows: Vec<_> = accounts
        .iter()
        .filter(|a| a.state == "ok")
        .flat_map(|a| &a.limits)
        .collect();
    let fraction = rows
        .iter()
        .map(|r| (r.pct as f32 / 100.0).clamp(0.0, 1.0))
        .fold(0.0, f32::max);
    let worst = worst_alert(rows.iter().copied());
    let state = if sync_error {
        IconState::SyncError
    } else if rows.is_empty() {
        IconState::Idle
    } else {
        match worst {
            Some(Alert::Hot) => IconState::Hot,
            Some(Alert::Warn) => IconState::Warn,
            None => IconState::Ok,
        }
    };
    IconChoice { state, fraction }
}

const COLOR_OK: [u8; 3] = [0x1a, 0x9c, 0x61];
const COLOR_WARN: [u8; 3] = [0xf2, 0x79, 0x2b];
const COLOR_HOT: [u8; 3] = [0xe0, 0x31, 0x31];
const COLOR_GRAY: [u8; 3] = [0x8b, 0x93, 0xa3];

/// The menu dot's color: the same palette as the ring, so the two never drift.
pub fn dot_rgb(dot: Dot) -> [u8; 3] {
    match dot {
        Dot::Ok => COLOR_OK,
        Dot::Warn => COLOR_WARN,
        Dot::Hot => COLOR_HOT,
        Dot::Unknown => COLOR_GRAY,
    }
}

const CENTER: f32 = 22.0;
const RADIUS: f32 = 16.0;
const HALF_WIDTH: f32 = 2.2;
/// Samples per pixel side, for smooth edges.
const SS: u32 = 4;
/// Below this a non-zero usage would not be visible.
const MIN_ARC: f32 = 0.03;

/// RGBA pixels, `SIZE` by `SIZE`.
pub fn render(choice: IconChoice) -> Vec<u8> {
    let (rgb, track) = match choice.state {
        IconState::Idle => (COLOR_GRAY, 0.6),
        IconState::Ok => (COLOR_OK, 0.28),
        IconState::Warn => (COLOR_WARN, 0.28),
        IconState::Hot => (COLOR_HOT, 0.28),
        IconState::SyncError => (COLOR_GRAY, 0.28),
    };
    let fraction = match choice.fraction {
        f if f <= 0.0 => 0.0,
        f => f.clamp(MIN_ARC, 1.0),
    };
    let bang = choice.state == IconState::SyncError;
    let mut out = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            // Ring coverage and bang coverage are tallied apart: the bang keeps its own color.
            let (mut ring, mut mark) = (0.0f32, 0u32);
            for sy in 0..SS {
                for sx in 0..SS {
                    let px = x as f32 + (sx as f32 + 0.5) / SS as f32;
                    let py = y as f32 + (sy as f32 + 0.5) / SS as f32;
                    let (dx, dy) = (px - CENTER, py - CENTER);
                    if ((dx * dx + dy * dy).sqrt() - RADIUS).abs() <= HALF_WIDTH {
                        // Clockwise from the top.
                        let turn =
                            dx.atan2(-dy).rem_euclid(std::f32::consts::TAU) / std::f32::consts::TAU;
                        ring += if turn <= fraction { 1.0 } else { track };
                    } else if bang && in_bang(px, py) {
                        mark += 1;
                    }
                }
            }
            let n = (SS * SS) as f32;
            let (ring_a, mark_a) = (ring / n, mark as f32 / n);
            let a = ring_a + mark_a;
            let color = if a > 0.0 {
                let mix = |i: usize| (rgb[i] as f32 * ring_a + COLOR_HOT[i] as f32 * mark_a) / a;
                [mix(0), mix(1), mix(2)]
            } else {
                [0.0; 3]
            };
            out.extend([
                color[0].round() as u8,
                color[1].round() as u8,
                color[2].round() as u8,
            ]);
            out.push((a * 255.0).round() as u8);
        }
    }
    out
}

/// The "!": a bar and a dot, in the middle of the ring.
fn in_bang(x: f32, y: f32) -> bool {
    let bar = (20.4..=23.6).contains(&x) && (13.0..=25.0).contains(&y);
    let dot = (x - 22.0).powi(2) + (y - 30.5).powi(2) <= 2.1 * 2.1;
    bar || dot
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
            removable: true,
            can_trash_folder: false,
            limits: rows,
            split: None,
            use_next: false,
            running: false,
            tasks: vec![],
        }
    }

    fn px(img: &[u8], x: u32, y: u32) -> [u8; 4] {
        let i = ((y * SIZE + x) * 4) as usize;
        [img[i], img[i + 1], img[i + 2], img[i + 3]]
    }

    #[test]
    fn menu_dots_use_the_ring_colors() {
        let ring = |state| {
            let img = render(IconChoice {
                state,
                fraction: 1.0,
            });
            let p = px(&img, 22, 6);
            [p[0], p[1], p[2]]
        };
        assert_eq!(dot_rgb(Dot::Ok), ring(IconState::Ok));
        assert_eq!(dot_rgb(Dot::Warn), ring(IconState::Warn));
        assert_eq!(dot_rgb(Dot::Hot), ring(IconState::Hot));
        assert_eq!(dot_rgb(Dot::Unknown), ring(IconState::Idle));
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
                fraction: 0.0
            }
        );
    }

    #[test]
    fn the_ring_shows_the_highest_usage_and_the_worst_alert() {
        let a = acct("ok", vec![row(22, None)]);
        assert_eq!(
            choose(false, std::slice::from_ref(&a)),
            IconChoice {
                state: IconState::Ok,
                fraction: 0.22
            }
        );
        let b = acct("ok", vec![row(10, None), row(64, Some(Alert::Warn))]);
        let c = acct("ok", vec![row(90, Some(Alert::Hot))]);
        assert_eq!(
            choose(false, &[a.clone(), b.clone()]).state,
            IconState::Warn
        );
        let all = choose(false, &[a, b, c]);
        assert_eq!((all.state, all.fraction), (IconState::Hot, 0.9));
    }

    #[test]
    fn a_sync_error_wins_and_keeps_the_usage() {
        let a = acct("ok", vec![row(90, Some(Alert::Hot))]);
        let c = choose(true, &[a]);
        assert_eq!((c.state, c.fraction), (IconState::SyncError, 0.9));
    }

    #[test]
    fn usage_over_100_is_a_full_ring() {
        let a = acct("ok", vec![row(130, Some(Alert::Hot))]);
        assert_eq!(choose(false, &[a]).fraction, 1.0);
    }

    #[test]
    fn icons_are_44px_with_transparent_corners() {
        for state in [
            IconState::Idle,
            IconState::Ok,
            IconState::Warn,
            IconState::Hot,
            IconState::SyncError,
        ] {
            let img = render(IconChoice {
                state,
                fraction: 0.5,
            });
            assert_eq!(img.len(), (SIZE * SIZE * 4) as usize);
            assert_eq!(px(&img, 0, 0)[3], 0);
            assert_eq!(px(&img, SIZE - 1, SIZE - 1)[3], 0);
        }
    }

    #[test]
    fn the_arc_fills_clockwise_from_the_top() {
        let img = render(IconChoice {
            state: IconState::Ok,
            fraction: 0.5,
        });
        // Ring radius 16 around (22, 22): the top (22, 6) and the right (38, 22) are filled, the left (6, 22) is only the track.
        let top = px(&img, 22, 6);
        let right = px(&img, 38, 22);
        let left = px(&img, 6, 22);
        assert_eq!(&top[..3], &[0x1a, 0x9c, 0x61]);
        assert_eq!(top[3], 255);
        assert_eq!(right[3], 255);
        assert!(left[3] > 0 && left[3] < 150, "track alpha {}", left[3]);
    }

    #[test]
    fn a_full_ring_has_no_track_gap() {
        let img = render(IconChoice {
            state: IconState::Hot,
            fraction: 1.0,
        });
        assert_eq!(px(&img, 6, 22)[3], 255);
        assert_eq!(&px(&img, 6, 22)[..3], &[0xe0, 0x31, 0x31]);
    }

    #[test]
    fn the_centre_is_hollow_except_for_the_error_bang() {
        let ok = render(IconChoice {
            state: IconState::Ok,
            fraction: 0.5,
        });
        assert_eq!(px(&ok, 22, 18)[3], 0);
        let err = render(IconChoice {
            state: IconState::SyncError,
            fraction: 0.5,
        });
        assert_eq!(px(&err, 22, 18)[3], 255);
        assert_eq!(&px(&err, 22, 18)[..3], &[0xe0, 0x31, 0x31]);
    }

    #[test]
    fn every_state_looks_different() {
        let imgs: Vec<_> = [
            IconState::Idle,
            IconState::Ok,
            IconState::Warn,
            IconState::Hot,
            IconState::SyncError,
        ]
        .map(|state| {
            render(IconChoice {
                state,
                fraction: 0.5,
            })
        })
        .into();
        for i in 0..imgs.len() {
            for j in i + 1..imgs.len() {
                assert_ne!(imgs[i], imgs[j], "{i} vs {j}");
            }
        }
    }
}
