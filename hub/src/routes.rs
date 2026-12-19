use crate::channels;
use crate::config::{Config, Kind};
use crate::history::Entry;
use crate::secrets::Secrets;

/// `*` matches any run of characters (empty included); everything else is exact.
pub fn matches(pattern: &str, s: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    if parts.len() == 1 {
        return pattern == s;
    }
    if s.len() < first.len() + last.len() || !s.starts_with(first) || !s.ends_with(last) {
        return false;
    }
    let mut rest = &s[first.len()..s.len() - last.len()];
    for p in &parts[1..parts.len() - 1] {
        match rest.find(p) {
            Some(i) => rest = &rest[i + p.len()..],
            None => return false,
        }
    }
    true
}

/// Channel names for `source`: the first matching route, else `defaultRoute`.
/// An empty list means history only.
pub fn resolve<'a>(cfg: &'a Config, source: &str) -> &'a [String] {
    cfg.routes
        .iter()
        .find(|r| matches(&r.source, source))
        .map_or(&cfg.default_route[..], |r| &r.channels[..])
}

fn outcome(r: Result<(), String>) -> String {
    match r {
        Ok(()) => "ok".into(),
        Err(k) => format!("error:{k}"),
    }
}

/// Delivers `e` along its route and fills `e.delivered`. When a non-empty list all fails,
/// the first configured desktop channel gets it as `fallback`.
pub async fn dispatch(
    http: &reqwest::Client,
    cfg: &Config,
    secrets: &Secrets,
    e: &mut Entry,
) {
    let names = resolve(cfg, &e.source);
    for name in names {
        let res = match cfg.channels.get(name) {
            Some(ch) => {
                let key = format!("channel.{name}");
                outcome(channels::deliver(http, ch, secrets.get(&key), e).await)
            }
            None => "error:unknown".into(),
        };
        e.delivered.insert(name.clone(), res);
    }
    let all_failed = !names.is_empty() && e.delivered.values().all(|v| v != "ok");
    if !all_failed {
        return;
    }
    let desktop = cfg
        .channels
        .iter()
        .find(|(n, c)| c.kind == Kind::Desktop && !names.contains(n));
    if let Some((_, ch)) = desktop {
        let r = outcome(channels::deliver(http, ch, None, e).await);
        e.delivered.insert("fallback".into(), format!("desktop:{r}"));
    }
}
