//! Tokens: 32 random bytes as hex. `secrets.json` keeps only SHA-256 hashes; the plaintext
//! lives in `owner.token`, the legacy `agent.token` and `agents/<slug>.token` (mode 600).
use crate::secrets::{AppToken, Secrets};
use crate::store::{write_atomic, Store};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io;
use subtle::ConstantTimeEq;

/// The app slug of the legacy `agent.token`, and its display name.
pub const LEGACY: &str = "legacy";
pub const LEGACY_NAME: &str = "Agent (legacy)";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// An agent app, named by the token it presented.
    Agent { app: String },
    /// A live job run. Only `POST /v1/notify` accepts it (ADR 0002).
    Job { name: String },
    Owner,
}

impl Scope {
    pub fn is_owner(&self) -> bool {
        matches!(self, Scope::Owner)
    }
}

/// Added by. `app` and `app_name` come from the token; the rest is what the caller reports,
/// so it is a claim (ADR 0002).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub app: String,
    pub app_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entrypoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<String>,
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn generate() -> io::Result<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|_| io::Error::other("random"))?;
    Ok(hex(&b))
}

pub fn hash(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

pub fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Both sides are fixed-length hex digests, so the compare time does not leak the token.
fn ct(stored: &str, presented: &str) -> bool {
    stored.as_bytes().ct_eq(presented.as_bytes()).into()
}

fn eq(stored: &Option<String>, presented: &str) -> bool {
    stored.as_deref().is_some_and(|s| ct(s, presented))
}

/// Every stored hash is compared, with no early exit, so timing does not tell which one hit.
pub fn scope_of(s: &Secrets, presented: &str) -> Option<Scope> {
    let h = hash(presented);
    let owner = eq(&s.tokens.owner, &h);
    let mut app = eq(&s.tokens.agent, &h).then(|| LEGACY.to_string());
    for (slug, t) in &s.tokens.agents {
        if ct(&t.hash, &h) {
            app = Some(slug.clone());
        }
    }
    match (owner, app) {
        (true, _) => Some(Scope::Owner),
        (false, Some(app)) => Some(Scope::Agent { app }),
        _ => None,
    }
}

/// The display name of an app slug.
pub fn app_name(s: &Secrets, app: &str) -> String {
    if app == LEGACY {
        return LEGACY_NAME.into();
    }
    s.tokens.agents.get(app).map_or_else(|| app.to_string(), |t| t.name.clone())
}

/// New tokens from `/v1/tokens/rotate`: the owner token, the legacy one when it is still
/// issued, and every agent app's.
pub struct Rotated {
    pub owner: String,
    pub agent: Option<String>,
    pub apps: BTreeMap<String, String>,
}

/// Order: `secrets.json`, then the token files, then memory, so a failure never leaves memory
/// accepting hashes that nothing on disk matches. A crash between the first two steps leaves
/// the owner token for `ensure` to repair; agent tokens then need a new rotate or issue.
pub fn rotate(store: &Store, s: &mut Secrets) -> io::Result<Rotated> {
    let owner = generate()?;
    let agent = s.tokens.agent.is_some().then(generate).transpose()?;
    let mut next = s.clone();
    next.tokens.owner = Some(hash(&owner));
    next.tokens.agent = agent.as_deref().map(hash);
    let mut apps = BTreeMap::new();
    for (slug, t) in next.tokens.agents.iter_mut() {
        let tok = generate()?;
        t.hash = hash(&tok);
        apps.insert(slug.clone(), tok);
    }
    next.save(&store.secrets())?;
    write_atomic(&store.owner_token(), owner.as_bytes())?;
    if let Some(a) = &agent {
        write_atomic(&store.agent_token(), a.as_bytes())?;
    }
    if !apps.is_empty() {
        std::fs::create_dir_all(store.agents_dir())?;
    }
    for (slug, tok) in &apps {
        write_atomic(&store.app_token(slug), tok.as_bytes())?;
    }
    *s = next;
    Ok(Rotated { owner, agent, apps })
}

/// Does the token file hold the token whose hash is stored?
fn matches_file(path: &std::path::Path, stored: &Option<String>) -> bool {
    std::fs::read_to_string(path).is_ok_and(|t| eq(stored, &hash(t.trim())))
}

/// Start. A fresh store gets the owner token and the legacy agent token. On an existing store
/// only the owner token is repaired, when its file is missing or does not match; agent tokens
/// are never touched, so an upgrade or a revoked legacy token never rotates anything.
/// Returns true for a fresh store.
pub fn ensure(store: &Store, s: &mut Secrets) -> io::Result<bool> {
    let t = &s.tokens;
    let fresh = t.owner.is_none() && t.agent.is_none() && t.agents.is_empty();
    if !fresh && matches_file(&store.owner_token(), &t.owner) {
        return Ok(false);
    }
    // Files first: a crash before `secrets.json` leaves the store as it was, and the next start redoes this.
    let mut next = s.clone();
    let owner = generate()?;
    write_atomic(&store.owner_token(), owner.as_bytes())?;
    next.tokens.owner = Some(hash(&owner));
    if fresh {
        let agent = generate()?;
        write_atomic(&store.agent_token(), agent.as_bytes())?;
        next.tokens.agent = Some(hash(&agent));
    }
    next.save(&store.secrets())?;
    *s = next;
    Ok(fresh)
}

/// Issues a token for a new agent app and returns it. File first, then `secrets.json`, then
/// memory: a crash leaves at most a token file that no hash matches.
pub fn issue(store: &Store, s: &mut Secrets, slug: &str, name: &str) -> io::Result<String> {
    let tok = generate()?;
    std::fs::create_dir_all(store.agents_dir())?;
    write_atomic(&store.app_token(slug), tok.as_bytes())?;
    let mut next = s.clone();
    next.tokens.agents.insert(slug.to_string(), AppToken { name: name.to_string(), hash: hash(&tok), created: now() });
    next.save(&store.secrets())?;
    *s = next;
    Ok(tok)
}

/// Removes an app's hash, then its token file. `legacy` clears `agent` and deletes
/// `agent.token`; the owner token is never touched. False when there was no such token.
pub fn revoke(store: &Store, s: &mut Secrets, slug: &str) -> io::Result<bool> {
    let mut next = s.clone();
    let (had, file) = if slug == LEGACY {
        (next.tokens.agent.take().is_some(), store.agent_token())
    } else {
        (next.tokens.agents.remove(slug).is_some(), store.app_token(slug))
    };
    if !had {
        return Ok(false);
    }
    next.save(&store.secrets())?;
    *s = next;
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An upgrade or a legacy revoke must never rotate a token: the window and remote hosts would break.
    #[test]
    fn ensure_keeps_an_old_store_and_a_revoke_never_rotates_the_owner() {
        let d = tempfile::tempdir().unwrap();
        let store = Store::new(d.path().to_path_buf()).unwrap();
        // A 0.2.1 store: owner and legacy agent hashes, no `agents`.
        let (owner, agent) = ("o".repeat(64), "a".repeat(64));
        std::fs::write(store.owner_token(), &owner).unwrap();
        std::fs::write(store.agent_token(), &agent).unwrap();
        std::fs::write(
            store.secrets(),
            format!(r#"{{"v":1,"tokens":{{"agent":"{}","owner":"{}"}}}}"#, hash(&agent), hash(&owner)),
        )
        .unwrap();
        let mut s = Secrets::load(&store.secrets()).unwrap();
        assert!(!ensure(&store, &mut s).unwrap());
        assert_eq!(s.tokens.owner.as_deref(), Some(hash(&owner).as_str()));
        assert_eq!(s.tokens.agent.as_deref(), Some(hash(&agent).as_str()));
        assert!(revoke(&store, &mut s, LEGACY).unwrap());
        assert!(!ensure(&store, &mut s).unwrap());
        assert_eq!(std::fs::read_to_string(store.owner_token()).unwrap(), owner);
        let on_disk = Secrets::load(&store.secrets()).unwrap();
        assert_eq!(on_disk.tokens.owner.as_deref(), Some(hash(&owner).as_str()));
        assert!(on_disk.tokens.agent.is_none() && !store.agent_token().exists());
    }
}
