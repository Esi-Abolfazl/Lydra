//! `clients/hosts.json`: the hosts a client talks to (name, URL, pinned fingerprint, token).
//! This module is its only writer. Writes hold an `fs2` lock and replace the file atomically.
use crate::store::write_atomic;
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::PathBuf;

#[derive(Clone, Serialize, Deserialize)]
pub struct Host {
    pub name: String,
    pub url: String,
    pub fingerprint: String,
    pub token: String,
}

#[derive(Serialize, Deserialize)]
struct File {
    v: u32,
    hosts: Vec<Host>,
}

fn dir() -> Result<PathBuf, String> {
    crate::store::clients_dir(std::env::consts::OS, &|k| std::env::var(k).ok())
}

fn path() -> Result<PathBuf, String> {
    Ok(dir()?.join("hosts.json"))
}

/// The name rule and the `https://` scheme: a token never travels over plain HTTP.
pub fn validate(h: &Host) -> Result<(), String> {
    if !crate::jobs::valid_name(&h.name) {
        return Err("host name: use a-z, 0-9 and -, at most 40 characters".into());
    }
    if !h.url.starts_with("https://") {
        return Err("host url must start with https://".into());
    }
    Ok(())
}

/// A missing file is an empty list; a broken file is an error.
pub fn load() -> Result<Vec<Host>, String> {
    match std::fs::read_to_string(path()?) {
        Ok(s) => serde_json::from_str::<File>(&s).map(|f| f.hosts).map_err(|_| "hosts.json is not valid".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("hosts.json: {:?}", e.kind())),
    }
}

/// Read, change, write under the lock. Returns what `f` returns.
fn modify<T>(f: impl FnOnce(&mut Vec<Host>) -> T) -> Result<T, String> {
    let io = |e: std::io::Error| format!("hosts.json: {:?}", e.kind());
    let dir = dir()?;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir).map_err(io)?;
    let lock = std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(dir.join("hosts.lock")).map_err(io)?;
    lock.lock_exclusive().map_err(io)?;
    let mut hosts = load()?;
    let out = f(&mut hosts);
    let data = serde_json::to_vec_pretty(&File { v: 1, hosts }).map_err(|_| "hosts.json".to_string())?;
    write_atomic(&path()?, &data).map_err(io)?;
    Ok(out)
}

pub fn add(h: Host) -> Result<(), String> {
    validate(&h)?;
    modify(|v| {
        v.retain(|x| x.name != h.name);
        v.push(h);
    })
}

/// True when a host of that name existed.
pub fn remove(name: &str) -> Result<bool, String> {
    modify(|v| {
        let n = v.len();
        v.retain(|x| x.name != name);
        v.len() != n
    })
}
