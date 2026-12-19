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

/// Non-secret channel fields. The secret (bot token, bearer) lives in `secrets.json`
/// under `channel.<name>`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Route {
    /// `*` matches any run of characters; otherwise exact.
    pub source: String,
    pub channels: Vec<String>,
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
    pub routes: Vec<Route>,
    pub default_route: Vec<String>,
    pub remote: Remote,
    pub tz: Option<String>,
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
                Channel { kind: Kind::Desktop, chat_id: None, url: None },
            );
            c.default_route = vec!["desktop".into()];
        }
        c.remote.enabled = remote;
        c
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        let data = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        crate::store::write_atomic(path, &data)
    }

    /// A missing file is the default config; a broken file is an error.
    pub fn load(path: &Path) -> Result<Config, String> {
        match std::fs::read_to_string(path) {
            Ok(s) => serde_json::from_str(&s).map_err(|e| format!("config.json: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
            Err(e) => Err(format!("config.json: {e}")),
        }
    }
}
