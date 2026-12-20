//! Next-run computation and the 15 s tick. Times are compared against `nextRunAt` in
//! `state.json`, which is saved before a run starts, so a restart never runs a slot twice.
use crate::core::Hub;
use crate::jobs::{parse_at, parse_every, Job, JobState, Schedule};
use crate::runner;
use jiff::civil::DateTime;
use jiff::tz::{AmbiguousOffset, TimeZone};
use jiff::{Span, Timestamp};
use std::sync::Arc;
use std::time::Duration;

pub const TICK: Duration = Duration::from_secs(15);

/// `config.tz`, else the host zone (jiff reads `TZ` and the system zone). A bad name falls back.
pub fn zone(name: Option<&str>) -> TimeZone {
    name.and_then(|n| TimeZone::get(n).ok())
        .unwrap_or_else(TimeZone::system)
}

/// The instant of a wall time. A time skipped by DST moves to the next valid minute;
/// a repeated one is the first occurrence only.
fn resolve(tz: &TimeZone, mut dt: DateTime) -> Option<Timestamp> {
    for _ in 0..24 * 60 {
        let a = tz.to_ambiguous_timestamp(dt);
        match a.offset() {
            AmbiguousOffset::Gap { .. } => dt = dt.checked_add(Span::new().minutes(1)).ok()?,
            _ => return a.earlier().ok(),
        }
    }
    None
}

/// First run time strictly after `after`.
pub fn next_run(s: &Schedule, after: Timestamp, tz: &TimeZone) -> Option<Timestamp> {
    if let Some(e) = &s.every {
        return after.checked_add(Span::new().seconds(parse_every(e).ok()? as i64)).ok();
    }
    let mut times: Vec<(i8, i8)> = s.at.as_ref()?.iter().filter_map(|t| parse_at(t).ok()).collect();
    times.sort();
    let weekdays = s.weekdays.as_deref().filter(|w| !w.is_empty());
    let first = after.to_zoned(tz.clone()).date();
    for d in 0..=8 {
        let date = first.checked_add(Span::new().days(d)).ok()?;
        if weekdays.is_some_and(|w| !w.contains(&(date.weekday().to_monday_one_offset() as u8))) {
            continue;
        }
        for (h, m) in &times {
            if let Some(t) = resolve(tz, date.at(*h, *m, 0, 0)).filter(|t| *t > after) {
                return Some(t);
            }
        }
    }
    None
}

#[derive(Debug, PartialEq, Eq)]
pub enum Plan {
    /// No `nextRunAt` yet: store this one, do not run.
    Init(Timestamp),
    Wait,
    /// Due: store `next` and run once. A missed run (sleep, restart) lands here too.
    Run { next: Timestamp },
}

/// What a tick does for one enabled job. `now` is a parameter so logic is checkable with a fake clock.
pub fn plan(s: &Schedule, stored: Option<Timestamp>, now: Timestamp, tz: &TimeZone) -> Option<Plan> {
    let Some(due) = stored else {
        return next_run(s, now, tz).map(Plan::Init);
    };
    if due > now {
        return Some(Plan::Wait);
    }
    let next = match &s.every {
        // Keep the grid: due + k periods, the first one after now. No back-fill after sleep.
        Some(e) => {
            let p = parse_every(e).ok()? as i64;
            let k = (now.as_second() - due.as_second()) / p + 1;
            due.checked_add(Span::new().seconds(k * p)).ok()?
        }
        None => next_run(s, now, tz)?,
    };
    Some(Plan::Run { next })
}

fn parse_ts(s: &Option<String>) -> Option<Timestamp> {
    s.as_deref()?.parse().ok()
}

/// Sets `nextRunAt` from now. Used when a job is approved, enabled or added enabled.
pub fn arm(hub: &Hub, job: &Job) {
    let tz = zone(hub.config.read().unwrap().tz.as_deref());
    let next = next_run(&job.schedule, Timestamp::now(), &tz).map(|t| t.to_string());
    // A failed save is logged by update_state; the tick plans the slot again.
    let _ = hub.update_state(&job.name, |s| s.next_run_at = next);
}

pub fn tick(hub: &Arc<Hub>, now: Timestamp) {
    let tz = zone(hub.config.read().unwrap().tz.as_deref());
    for job in Job::list(&hub.store).into_iter().map(|(j, _)| j).filter(|j| j.state == JobState::Enabled) {
        // Load, plan and store under one lock: `arm` may set `nextRunAt` between a separate load and save.
        let mut run = false;
        let saved = hub.update_state(&job.name, |st| match plan(&job.schedule, parse_ts(&st.next_run_at), now, &tz) {
            Some(Plan::Init(t)) => st.next_run_at = Some(t.to_string()),
            // Persist the next slot first: a crash after spawn must not repeat this one.
            Some(Plan::Run { next }) => {
                st.next_run_at = Some(next.to_string());
                run = true;
            }
            Some(Plan::Wait) | None => {}
        });
        if run {
            if !saved {
                hub.log(&format!("job {} not started: next run could not be saved", job.name));
            } else if hub.runs.running(&job.name) {
                hub.log(&format!("job {} still running, run skipped", job.name));
            } else {
                runner::start(hub, job, false);
            }
        }
    }
}

/// Ticks until `stop` flips to true.
pub async fn run(hub: Arc<Hub>, mut stop: tokio::sync::watch::Receiver<bool>) {
    let mut iv = tokio::time::interval(TICK);
    iv.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = iv.tick() => tick(&hub, Timestamp::now()),
            _ = stop.wait_for(|v| *v) => return,
        }
    }
}
