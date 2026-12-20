use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

/// SHA-256 hex of each token. The tokens themselves are never stored here.
/// `agent` is the legacy agent token (`agent.token`); `agents` holds one per agent app.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TokenHashes {
    pub agent: Option<String>,
    pub owner: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agents: BTreeMap<String, AppToken>,
}

/// One agent app's token: the display name, its hash and when it was issued (RFC 3339 UTC).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppToken {
    pub name: String,
    pub hash: String,
    pub created: String,
}

/// `secrets.json`: mode 600, atomic writes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Secrets {
    pub v: u32,
    #[serde(default)]
    pub values: BTreeMap<String, String>,
    #[serde(default)]
    pub tokens: TokenHashes,
}

impl Default for Secrets {
    fn default() -> Self {
        Secrets {
            v: 1,
            values: BTreeMap::new(),
            tokens: TokenHashes::default(),
        }
    }
}

impl Secrets {
    pub fn load(path: &Path) -> io::Result<Secrets> {
        match std::fs::read_to_string(path) {
            Ok(s) => serde_json::from_str(&s).map_err(|_| io::Error::other("secrets.json is not valid")),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Secrets::default()),
            Err(e) => Err(e),
        }
    }

    /// Key format: `channel.<name>`.
    pub fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str)
    }

    pub fn set(&mut self, key: &str, value: &str) {
        self.values.insert(key.to_string(), value.to_string());
    }

    pub fn save(&self, path: &Path) -> io::Result<()> {
        crate::store::write_atomic(path, &serde_json::to_vec_pretty(self).map_err(io::Error::other)?)
    }
}
