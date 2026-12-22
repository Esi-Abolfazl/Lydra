use std::path::{Path, PathBuf};

/// Longest socket path we accept. macOS `sun_path` holds 104 bytes, Linux 108.
const SUN_PATH_MAX: usize = 100;

/// Paths of the hub store. lydrad is its only writer.
#[derive(Debug, Clone)]
pub struct Store {
    pub root: PathBuf,
}

/// Store root: `LYDRA_HOME`, else the macOS app folder, else `/data` (Docker, Linux).
/// `os` is `std::env::consts::OS`; `get` reads an environment variable.
pub fn root(os: &str, get: &dyn Fn(&str) -> Option<String>) -> Result<PathBuf, String> {
    let var = |k: &str| get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    if let Some(h) = var("LYDRA_HOME") {
        return Ok(h);
    }
    if os == "macos" {
        let home = var("HOME").ok_or("HOME is not set; set LYDRA_HOME")?;
        return Ok(home.join("Library/Application Support/io.github.esi-abolfazl.lydra/hub"));
    }
    Ok(PathBuf::from("/data"))
}

/// Folder of `hosts.json` (client side secrets). `LYDRA_CLIENTS`, else a per-OS config folder.
/// It never depends on `LYDRA_HOME` and never lies inside the hub store: lydrad is that store's only writer.
pub fn clients_dir(os: &str, get: &dyn Fn(&str) -> Option<String>) -> Result<PathBuf, String> {
    let var = |k: &str| get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    if let Some(c) = var("LYDRA_CLIENTS") {
        return Ok(c);
    }
    let home = var("HOME").ok_or("HOME is not set; set LYDRA_CLIENTS")?;
    if os == "macos" {
        return Ok(home.join("Library/Application Support/io.github.esi-abolfazl.lydra/clients"));
    }
    Ok(var("XDG_CONFIG_HOME").unwrap_or_else(|| home.join(".config")).join("lydra/clients"))
}

impl Store {
    /// Fails when the socket path is too long for a unix socket.
    pub fn new(root: PathBuf) -> Result<Store, String> {
        let s = Store { root };
        let sock = s.socket();
        let n = sock.as_os_str().len();
        if n >= SUN_PATH_MAX {
            return Err(format!(
                "socket path is {n} bytes, over the {SUN_PATH_MAX} byte limit: {}. Set LYDRA_HOME to a shorter folder",
                sock.display()
            ));
        }
        Ok(s)
    }
    fn at(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
    pub fn socket(&self) -> PathBuf {
        self.at("lydrad.sock")
    }
    pub fn history(&self) -> PathBuf {
        self.at("history.jsonl")
    }
    pub fn config(&self) -> PathBuf {
        self.at("config.json")
    }
    /// The last test result per channel (`channel-tests.json`).
    pub fn channel_tests(&self) -> PathBuf {
        self.at("channel-tests.json")
    }
    /// How far each other machine's notifications were relayed.
    pub fn relay(&self) -> PathBuf {
        self.at("relay.json")
    }
    pub fn secrets(&self) -> PathBuf {
        self.at("secrets.json")
    }
    pub fn lock(&self) -> PathBuf {
        self.at("lydrad.lock")
    }
    pub fn tls_dir(&self) -> PathBuf {
        self.at("tls")
    }
    pub fn owner_token(&self) -> PathBuf {
        self.at("owner.token")
    }
    pub fn agent_token(&self) -> PathBuf {
        self.at("agent.token")
    }
    pub fn agents_dir(&self) -> PathBuf {
        self.at("agents")
    }
    /// One agent app's token file. `slug` follows the job-name rule, so it never leaves the folder.
    pub fn app_token(&self, slug: &str) -> PathBuf {
        self.agents_dir().join(format!("{slug}.token"))
    }
    pub fn log(&self) -> PathBuf {
        self.at("lydrad.log")
    }
    pub fn jobs_dir(&self) -> PathBuf {
        self.at("jobs")
    }
    pub fn job_dir(&self, name: &str) -> PathBuf {
        self.at("jobs").join(name)
    }
}

/// Creates the store folder. Used by lydrad only.
pub fn ensure(root: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(root)
}

/// Temp file in the same folder (created 600), fsync, rename.
pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut f = opts.open(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    std::fs::rename(&tmp, path)
}
