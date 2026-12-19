//! Tokens: 32 random bytes as hex. `secrets.json` keeps only SHA-256 hashes; the
//! plaintext lives in `owner.token` and `agent.token` (mode 600).
use crate::secrets::Secrets;
use crate::store::{write_atomic, Store};
use sha2::{Digest, Sha256};
use std::io;
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Agent,
    Owner,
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

fn eq(stored: &Option<String>, presented: &str) -> bool {
    // Both sides are fixed-length hex digests, so the compare time does not leak the token.
    stored
        .as_deref()
        .is_some_and(|s| s.as_bytes().ct_eq(presented.as_bytes()).into())
}

/// Owner is checked too even when the agent matched, so timing does not tell which one hit.
pub fn scope_of(s: &Secrets, presented: &str) -> Option<Scope> {
    let h = hash(presented);
    let (agent, owner) = (eq(&s.tokens.agent, &h), eq(&s.tokens.owner, &h));
    if owner {
        Some(Scope::Owner)
    } else if agent {
        Some(Scope::Agent)
    } else {
        None
    }
}

/// New agent and owner tokens. Order: `secrets.json`, then the token files, then memory,
/// so a failure never leaves memory accepting hashes that nothing on disk matches.
/// A crash between the first two steps is repaired by `ensure` at the next start.
/// Returns `(agent, owner)`.
pub fn rotate(store: &Store, s: &mut Secrets) -> io::Result<(String, String)> {
    let (agent, owner) = (generate()?, generate()?);
    let mut next = s.clone();
    next.tokens.agent = Some(hash(&agent));
    next.tokens.owner = Some(hash(&owner));
    next.save(&store.secrets())?;
    write_atomic(&store.agent_token(), agent.as_bytes())?;
    write_atomic(&store.owner_token(), owner.as_bytes())?;
    *s = next;
    Ok((agent, owner))
}

/// Does the token file hold the token whose hash is stored?
fn matches_file(path: &std::path::Path, stored: &Option<String>) -> bool {
    std::fs::read_to_string(path).is_ok_and(|t| eq(stored, &hash(t.trim())))
}

/// Start: create both tokens when either is missing or a token file does not match its
/// stored hash. Returns true when it did. A hash without its token file cannot be recovered.
pub fn ensure(store: &Store, s: &mut Secrets) -> io::Result<bool> {
    if matches_file(&store.agent_token(), &s.tokens.agent) && matches_file(&store.owner_token(), &s.tokens.owner) {
        return Ok(false);
    }
    rotate(store, s)?;
    Ok(true)
}
