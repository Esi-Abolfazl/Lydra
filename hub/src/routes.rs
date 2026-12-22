//! Where a notification goes (ADR 0004): each channel has a default and a level; a source
//! can switch a channel on or off against that default.
use crate::channels;
use crate::config::{Config, Kind, Reach, Toggle};
use crate::history::Entry;
use crate::secrets::Secrets;

/// The key exceptions are stored under. A job's notices (its own token, or lydrad's failed-run
/// notice) share `job.<name>`; the entry keeps the source it declared. A relayed notice adds
/// `@<machine>`, so a job here and one of the same name there have their own settings.
pub fn rule_key(e: &Entry) -> String {
    match &e.via {
        Some(v) => format!("{}@{}", local_key(e), v.host),
        None => local_key(e),
    }
}

/// A key exceptions can be stored under: a source, or `<source>@<machine>`. No sender can declare the second form.
pub fn valid_key(k: &str) -> bool {
    match k.split_once('@') {
        Some((s, host)) => valid_source(s) && crate::jobs::valid_name(host),
        None => valid_source(k),
    }
}

pub fn valid_source(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'_' | b'-'))
}

fn local_key(e: &Entry) -> String {
    if let Some(a) = e.added_by.as_ref().filter(|o| o.app.starts_with("job.")) {
        return a.app.clone();
    }
    match &e.run {
        Some(r) if !r.job.is_empty() => format!("job.{}", r.job),
        _ => e.source.clone(),
    }
}

/// How a channel serves a rule key: `Some("default")`, `Some("on")`, or `None` when it does not.
pub fn serves(cfg: &Config, key: &str, channel: &str) -> Option<&'static str> {
    let ch = cfg.channels.get(channel)?;
    // An exception equal to the channel's default is inactive: a default change keeps the list.
    match (cfg.sources.get(key).and_then(|m| m.get(channel)), ch.default) {
        (Some(Toggle::On), Reach::None) => Some("on"),
        (Some(Toggle::Off), Reach::All) | (_, Reach::None) => None,
        (_, Reach::All) => Some("default"),
    }
}

fn outcome(r: Result<(), String>) -> String {
    match r {
        Ok(()) => "ok".into(),
        Err(k) => format!("error:{k}"),
    }
}

/// Delivers `e` to the channels its rule key picks and fills `e.routed` and `e.delivered`.
/// A channel whose level filter holds it back records `skipped:level:<level>` (`warn` or `error`). Only when at least one
/// channel was tried and every try failed does the first other desktop channel get it as
/// `fallback`, whatever its level.
pub async fn dispatch(http: &reqwest::Client, cfg: &Config, secrets: &Secrets, e: &mut Entry) {
    let key = rule_key(e);
    e.rule = Some(key.clone());
    let (mut tried, mut delivered) = (0, 0);
    for (name, ch) in &cfg.channels {
        let Some(why) = serves(cfg, &key, name) else { continue };
        e.routed.insert(name.clone(), why.into());
        if !ch.level.passes(e.level.as_deref()) {
            // The level that held it back is part of the value, so the window never re-reads the channel's current level.
            e.delivered.insert(name.clone(), format!("skipped:level:{}", ch.level.as_str()));
            continue;
        }
        tried += 1;
        let r = outcome(channels::deliver(http, ch, secrets.get(&format!("channel.{name}")), e).await);
        delivered += usize::from(r == "ok");
        e.delivered.insert(name.clone(), r);
    }
    if tried == 0 || delivered > 0 {
        return;
    }
    let desktop = cfg.channels.iter().find(|(n, c)| c.kind == Kind::Desktop && !e.routed.contains_key(*n));
    if let Some((_, ch)) = desktop {
        let r = outcome(channels::deliver(http, ch, None, e).await);
        e.delivered.insert("fallback".into(), format!("desktop:{r}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Channel, MinLevel};
    use crate::history::{new_entry, JobRun};
    use std::collections::BTreeMap;

    fn ch(kind: Kind, default: Reach, level: MinLevel) -> Channel {
        Channel { kind, default, level, chat_id: None, url: None }
    }

    #[tokio::test]
    async fn defaults_exceptions_job_key_level_and_fallback() {
        let mut cfg = Config::default();
        // `hook` fails fast: a webhook with no address is `error:no-url`.
        cfg.channels.insert("hook".into(), ch(Kind::Webhook, Reach::All, MinLevel::Error));
        cfg.channels.insert("mute".into(), ch(Kind::Webhook, Reach::None, MinLevel::All));
        cfg.channels.insert("desk".into(), ch(Kind::Desktop, Reach::None, MinLevel::All));
        cfg.set_exception("noisy", "hook", Some(Toggle::Off));
        cfg.set_exception("noisy", "mute", Some(Toggle::On));
        cfg.set_exception("job.scan", "hook", Some(Toggle::Off));
        cfg.set_exception("job.scan", "desk", Some(Toggle::Off)); // equals the default: not stored
        assert_eq!(cfg.sources["job.scan"].len(), 1);

        // Changing a default keeps the stored exceptions; only the ones that differ apply.
        // `hook` All -> None -> All keeps `noisy` off.
        cfg.channels.get_mut("hook").unwrap().default = Reach::None;
        assert_eq!(serves(&cfg, "noisy", "hook"), None);
        assert_eq!(cfg.sources["noisy"].len(), 2);
        cfg.channels.get_mut("hook").unwrap().default = Reach::All;
        assert_eq!(serves(&cfg, "noisy", "hook"), None);
        assert_eq!(serves(&cfg, "other", "hook"), Some("default"));
        cfg.normalize();
        assert_eq!(cfg.sources["noisy"].len(), 2);
        assert_eq!(serves(&cfg, "noisy", "mute"), Some("on"));

        let http = channels::client();
        let sec = Secrets::default();
        let entry = |source: &str, level: Option<&str>| {
            let mut e = new_entry(None, chrono::Utc::now(), "h", source, "t", "m", None, None);
            e.level = level.map(String::from);
            e
        };

        // Default channel gets it; an info notice is held back by its level, so there is no fallback.
        let mut e = entry("other", None);
        dispatch(&http, &cfg, &sec, &mut e).await;
        assert_eq!(e.routed, BTreeMap::from([("hook".to_string(), "default".to_string())]));
        assert_eq!(e.delivered, BTreeMap::from([("hook".to_string(), "skipped:level:error".to_string())]));

        // Off removes the default; On adds a channel that is off by default. `mute` fails, so
        // every attempt failed, and the desktop channel is the fallback (`unsupported` off macOS).
        let mut e = entry("noisy", Some("error"));
        dispatch(&http, &cfg, &sec, &mut e).await;
        assert_eq!(e.routed.keys().collect::<Vec<_>>(), ["mute"]);
        assert_eq!(e.routed["mute"], "on");
        assert_eq!(e.delivered["mute"], "error:no-url");
        assert!(e.delivered["fallback"].starts_with("desktop:"));

        // A job-token notice and the failed-run notice share `job.<name>`, whatever source was declared.
        let mut e = entry("anything", Some("error"));
        e.added_by = Some(crate::auth::Origin { app: "job.scan".into(), app_name: "Job scan".into(), session: None, entrypoint: None, cwd: None, model: None, client: None });
        assert_eq!(rule_key(&e), "job.scan");
        let mut e = entry("lydrad", Some("error"));
        e.run = Some(JobRun { job: "scan".into(), command: String::new(), exit: "1".into(), ran_secs: 0, output: vec![] });
        assert_eq!(rule_key(&e), "job.scan");
        dispatch(&http, &cfg, &sec, &mut e).await;
        assert!(e.routed.is_empty() && e.delivered.is_empty());
        assert_eq!(e.rule.as_deref(), Some("job.scan"));
    }
}
