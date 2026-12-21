use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Desktop,
    Telegram,
    Webhook,
}

/// Which sources a channel serves unless a source has an exception (ADR 0004).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reach {
    #[default]
    All,
    None,
}

/// The lowest notification level a channel delivers. A notification with no level counts as info.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MinLevel {
    #[default]
    All,
    Warn,
    Error,
}

impl MinLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            MinLevel::All => "all",
            MinLevel::Warn => "warn",
            MinLevel::Error => "error",
        }
    }

    /// True when a notification of `level` passes. `success` and `info` rank lowest.
    pub fn passes(self, level: Option<&str>) -> bool {
        let rank = match level {
            Some("error") => 2,
            Some("warning") => 1,
            _ => 0,
        };
        rank >= self as u8
    }
}

/// A source's exception to a channel's default.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Toggle {
    On,
    Off,
}

/// Non-secret channel fields. The secret (bot token, bearer) lives in `secrets.json`
/// under `channel.<name>`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub kind: Kind,
    #[serde(default)]
    pub default: Reach,
    #[serde(default)]
    pub level: MinLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// The routing of 0.4.x, read once by `Config::load` (ADR 0004).
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Legacy {
    routes: Vec<LegacyRoute>,
    default_route: Vec<String>,
}

#[derive(Deserialize)]
struct LegacyRoute {
    source: String,
    channels: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Remote {
    pub enabled: bool,
    pub port: u16,
}

impl Default for Remote {
    fn default() -> Self {
        Remote {
            enabled: false,
            port: 7878,
        }
    }
}

/// `config.json` of the hub store.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub channels: BTreeMap<String, Channel>,
    /// Exceptions only, by rule key then channel. Setting one equal to the channel's default removes it.
    /// A later default change can leave a stored one equal to the new default: it is kept, inactive, and `serves()` ignores it (ADR 0004).
    pub sources: BTreeMap<String, BTreeMap<String, Toggle>>,
    pub remote: Remote,
    pub tz: Option<String>,
}

/// True when `t` is an exception to the channel's default (not a repeat of it).
pub fn differs(c: &Channel, t: Toggle) -> bool {
    (c.default == Reach::All) != (t == Toggle::On)
}

/// `*` matches any run of characters; everything else is literal.
fn glob_match(pat: &str, s: &str) -> bool {
    match pat.split_once('*') {
        None => pat == s,
        Some((head, rest)) => {
            s.strip_prefix(head).is_some_and(|t| (0..=t.len()).filter(|i| t.is_char_boundary(*i)).any(|i| glob_match(rest, &t[i..])))
        }
    }
}

impl Config {
    /// First-start config: macOS gets a desktop channel and routes everything to it.
    /// `remote` turns HTTPS on from the start (Docker sets `LYDRA_REMOTE=1`). Only the first
    /// start reads this: later starts use the saved `config.json`.
    pub fn seed(os: &str, remote: bool) -> Config {
        let mut c = Config::default();
        if os == "macos" {
            c.channels.insert(
                "desktop".into(),
                Channel { kind: Kind::Desktop, default: Reach::All, level: MinLevel::All, chat_id: None, url: None },
            );
        }
        c.remote.enabled = remote;
        c
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let data = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        crate::store::write_atomic(path, &data)
    }

    /// A missing file is the default config; a broken file is an error. A 0.4.x file with
    /// `routes` or `defaultRoute` is migrated and saved once.
    pub fn load(path: &Path) -> Result<Config, String> {
        match std::fs::read_to_string(path) {
            Ok(s) => {
                let bad = |e: serde_json::Error| format!("config.json: {e}");
                let v: serde_json::Value = serde_json::from_str(&s).map_err(bad)?;
                let mut c: Config = serde_json::from_value(v.clone()).map_err(bad)?;
                if v.get("routes").is_some() || v.get("defaultRoute").is_some() {
                    c.migrate(serde_json::from_value(v).map_err(bad)?);
                    // A failed save repeats the migration on the next start; lydrad runs on the migrated config meanwhile.
                    if let Err(e) = c.save(path) {
                        eprintln!("config.json: migrated config not saved: {:?}", e.kind());
                    }
                }
                Ok(c)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(format!("config.json: {e}")),
        }
    }

    /// Default route members become `all`, the rest `none`; each exact-source route becomes
    /// exceptions against those defaults. A wildcard route has no equivalent and is dropped.
    fn migrate(&mut self, l: Legacy) {
        for (n, ch) in self.channels.iter_mut() {
            ch.default = if l.default_route.contains(n) { Reach::All } else { Reach::None };
        }
        let mut seen = std::collections::BTreeSet::new();
        let mut wildcards: Vec<String> = Vec::new();
        for r in l.routes {
            // The first matching route won in 0.4.x: a repeat, or an exact route a wildcard above it shadowed, never applied.
            if !seen.insert(r.source.clone()) || wildcards.iter().any(|w| glob_match(w, &r.source)) {
                continue;
            }
            if r.source.contains('*') {
                eprintln!("config.json: dropped wildcard route {}", r.source);
                wildcards.push(r.source);
                continue;
            }
            for n in self.channels.keys().cloned().collect::<Vec<_>>() {
                let t = if r.channels.contains(&n) { Toggle::On } else { Toggle::Off };
                self.sources.entry(r.source.clone()).or_default().insert(n, t);
            }
        }
        for m in self.sources.values_mut() {
            let chans = &self.channels;
            m.retain(|n, t| chans.get(n).is_some_and(|c| differs(c, *t)));
        }
        self.normalize();
    }

    /// Sets or clears (`None`) one exception. A value equal to the channel's current default is
    /// not stored. Other stored exceptions stay, even when a default change made them inactive.
    pub fn set_exception(&mut self, source: &str, channel: &str, t: Option<Toggle>) {
        let active = t.filter(|t| self.channels.get(channel).is_some_and(|c| differs(c, *t)));
        match active {
            Some(t) => {
                self.sources.entry(source.to_string()).or_default().insert(channel.to_string(), t);
            }
            None => {
                if let Some(m) = self.sources.get_mut(source) {
                    m.remove(channel);
                }
            }
        }
        self.normalize();
    }

    /// Drops exceptions that name no channel, and empty source maps. An exception equal to its
    /// channel's default stays (inactive): changing a default must not lose the list.
    pub fn normalize(&mut self) {
        let chans = &self.channels;
        for m in self.sources.values_mut() {
            m.retain(|n, _| chans.contains_key(n));
        }
        self.sources.retain(|_, m| !m.is_empty());
    }
}
