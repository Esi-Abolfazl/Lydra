//! An automation installed before Lydra: how to see it (plan D2) and how to take it over (D5). Its folder, state and
//! code are never deleted.
use super::review::{self, hub_msg, Hub};
use super::{claude_cli, codex_cli, gemini_cli, plugin, Ctx};
use fs2::FileExt;
use serde_json::{json, Value};
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

const LABEL: &str = "local.retro-automation";
const UNSURE: &str = "Lydra could not check for an older Retro.";
/// In Lydra's data: the old folder its data came from. That folder is never copied again, or it would replace newer data.
const TAKEN: &str = "taken-over-from";
const RUNNING: &str = "The old automation is running now. Try again when it ends.";

#[derive(Debug, Default)]
pub struct Older {
    /// Where its `retro.py` is, when a sign names it.
    pub folder: Option<PathBuf>,
    /// Its lydrad jobs that are enabled or running.
    jobs: Vec<String>,
    loaded: bool,
    plist: bool,
    hook: bool,
}

impl Older {
    /// It can start a paid run. A hook alone only shows a notice.
    pub fn active(&self) -> bool {
        !self.jobs.is_empty() || self.loaded || self.plist
    }
}

/// True when this older install's data already moved to Lydra.
pub fn taken(ctx: &Ctx, old: &Older) -> bool {
    let from = std::fs::read_to_string(review::data_dir(ctx).join(TAKEN)).ok();
    from.is_some_and(|f| old.folder.as_ref().is_none_or(|o| Path::new(&f) == o))
}

fn target(label: &str) -> String {
    // SAFETY: getuid has no arguments and cannot fail.
    format!("gui/{}{label}", unsafe { libc::getuid() })
}

async fn system(program: &Path, args: &[&str]) -> Result<(bool, Vec<u8>), String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    let (code, out) = claude_cli::output(cmd, None, Duration::from_secs(10)).await.map_err(|_| UNSURE)?;
    Ok((code == Some(0), out))
}

async fn launchctl(ctx: &Ctx, args: &[&str]) -> Result<(bool, String), String> {
    let (ok, out) = system(&ctx.launchctl, args).await?;
    Ok((ok, String::from_utf8_lossy(&out).into_owned()))
}

fn plist(ctx: &Ctx) -> PathBuf {
    ctx.home.join("Library/LaunchAgents").join(format!("{LABEL}.plist"))
}

/// The folder of a path that ends in `retro.py`.
fn folder_of(path: &str) -> Option<PathBuf> {
    let path = Path::new(path.trim().trim_matches(['"', '\'']));
    (path.is_absolute() && path.file_name()? == "retro.py").then(|| path.parent().map(Path::to_path_buf))?
}

/// The session-start hook an older installer wrote into `settings.json`.
fn hook_folder(ctx: &Ctx, settings: &Path) -> Result<Option<Option<PathBuf>>, String> {
    let text = match std::fs::read_to_string(settings) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(UNSURE.into()),
    };
    let doc: Value = serde_json::from_str(&text).map_err(|_| UNSURE)?;
    let groups = doc["hooks"]["SessionStart"].as_array().into_iter().flatten();
    Ok(groups.flat_map(|g| g["hooks"].as_array().into_iter().flatten()).find_map(|h| {
        let command = h["command"].as_str()?.strip_suffix(" --notice")?;
        let command = command.trim().trim_matches(['"', '\'']);
        (command.ends_with("/retro.py") && !Path::new(command).starts_with(&ctx.tools)).then(|| folder_of(command))
    }))
}

/// None when no older automation is active. A check that fails is an error, which callers treat as "there".
pub async fn find(ctx: &Ctx, jobs: &[Value]) -> Result<Option<Older>, String> {
    let mut old = Older::default();
    let mut folders = vec![];
    for entry in jobs {
        let cmd: Vec<&str> = entry["job"]["cmd"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let active = entry["job"]["state"] == "enabled" || entry["running"] == true;
        if active && cmd.iter().any(|a| a.contains("retro.py")) {
            old.jobs.push(entry["job"]["name"].as_str().ok_or(UNSURE)?.to_string());
            folders.extend(cmd.iter().find_map(|a| folder_of(a)));
        }
    }
    old.loaded = cfg!(target_os = "macos") && launchctl(ctx, &["print", &target(&format!("/{LABEL}"))]).await?.0;
    let plist = plist(ctx);
    if plist.try_exists().map_err(|_| UNSURE)? {
        // A plist that is not loaded still starts at the next login, unless it is disabled.
        let (_, list) = launchctl(ctx, &["print-disabled", &target("")]).await?;
        let off = list.lines().any(|l| l.contains(&format!("\"{LABEL}\"")) && (l.ends_with("disabled") || l.ends_with("true")));
        old.plist = !off;
    }
    if old.loaded || old.plist {
        let path = plist.to_string_lossy();
        let out = system(Path::new("/usr/bin/plutil"), &["-extract", "ProgramArguments", "json", "-o", "-", &path]).await;
        let args: Vec<String> = out.ok().and_then(|(_, o)| serde_json::from_slice(&o).ok()).unwrap_or_default();
        folders.extend(args.iter().find_map(|a| folder_of(a)));
    }
    let mut settings = vec![ctx.claude_config.join("settings.json"), ctx.home.join(".claude/settings.json")];
    settings.dedup();
    for file in settings {
        if let Some(folder) = hook_folder(ctx, &file)? {
            old.hook = true;
            folders.extend(folder);
        }
    }
    if old.jobs.is_empty() && !old.loaded && !old.plist && !old.hook {
        return Ok(None);
    }
    old.folder = folders.into_iter().next();
    // A development build reads and changes scratch folders only.
    if let (Some(home), Some(folder)) = (&ctx.forbidden, &old.folder) {
        if !super::place::outside(folder, home) {
            return Err("A development build leaves an install in your home folder alone.".into());
        }
    }
    Ok(Some(old))
}

/// The old script's own locks, held so no run of it starts during the copy.
fn lock(state: &Path) -> Result<Vec<File>, String> {
    if !state.is_dir() {
        return Ok(vec![]);
    }
    ["retro.lock", "inbox.lock"].iter().map(|name| {
        let file = File::options().create(true).append(true).open(state.join(name)).map_err(|_| "Lydra could not lock the old automation.")?;
        file.try_lock_exclusive().map_err(|_| RUNNING)?;
        Ok(file)
    }).collect()
}

fn same(a: &Path, b: &Path) -> std::io::Result<bool> {
    if !a.is_dir() {
        return Ok(std::fs::read(a)? == std::fs::read(b)?);
    }
    let mut count = 0;
    for entry in std::fs::read_dir(a)? {
        let entry = entry?;
        count += 1;
        if !same(&entry.path(), &b.join(entry.file_name()))? {
            return Ok(false);
        }
    }
    Ok(count == std::fs::read_dir(b)?.count())
}

/// The copy of the old data, in place of Lydra's. Data Lydra had before moves aside and stays.
struct Copied {
    aside: Option<PathBuf>,
}

fn copy_data(ctx: &Ctx, folder: &Path) -> Result<Copied, String> {
    let fail = |e: std::io::Error| format!("Lydra could not copy the old data ({:?}).", e.kind());
    let data = review::data_dir(ctx);
    let new = ctx.tools.join("retro-data.new");
    if new.exists() {
        std::fs::remove_dir_all(&new).map_err(fail)?;
    }
    review::private_dir(&new)?;
    for name in ["state", "config.json"] {
        let (from, to) = (folder.join(name), new.join(name));
        if from.is_dir() {
            plugin::copy_tree(&from, &to).map_err(fail)?;
        } else if from.is_file() {
            std::fs::copy(&from, &to).map_err(fail)?;
        } else {
            continue;
        }
        if !same(&from, &to).map_err(fail)? {
            return Err("The copy of the old data does not match. Nothing changed.".into());
        }
    }
    // ChatGPT and Gemini state are Lydra's own: the old automation only knew Claude.
    for sub in ["state/chatgpt", "state/gemini"] {
        let (mine, kept) = (data.join(sub), new.join(sub));
        if mine.is_dir() {
            if kept.exists() {
                std::fs::remove_dir_all(&kept).map_err(fail)?;
            }
            review::private_dir(&new.join("state"))?;
            plugin::copy_tree(&mine, &kept).map_err(fail)?;
        }
    }
    std::fs::write(new.join(TAKEN), folder.to_string_lossy().as_bytes()).map_err(fail)?;
    let aside = match data.exists() {
        true => {
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
            let aside = ctx.tools.join(format!("retro-data.before-{stamp}"));
            std::fs::rename(&data, &aside).map_err(fail)?;
            Some(aside)
        }
        false => None,
    };
    let copied = Copied { aside };
    if let Err(e) = std::fs::rename(&new, &data) {
        copied.undo(ctx);
        return Err(fail(e));
    }
    Ok(copied)
}

impl Copied {
    fn undo(&self, ctx: &Ctx) {
        let data = review::data_dir(ctx);
        // Only the copy goes. The old folder has the original.
        let _ = std::fs::remove_dir_all(&data);
        if let Some(aside) = &self.aside {
            if std::fs::rename(aside, &data).is_err() {
                (ctx.log)("review: could not put Lydra's earlier data back");
            }
        }
    }
}

/// The limits the old script has in its code: its config has none. Moving it to Lydra keeps them.
pub fn old_limits(folder: &Path) -> Value {
    let code = std::fs::read_to_string(folder.join("retro.py")).unwrap_or_default();
    let number = |name: &str| {
        code.lines().find_map(|l| l.strip_prefix(name)?.strip_prefix(" = ")?.split_whitespace().next()?.parse::<u8>().ok())
    };
    // The most the script accepts.
    let all = [("dailyCalls", "MAX_CALLS", 30), ("dailyProposals", "DAILY_PROPOSALS", 20), ("weeklyProposals", "WEEKLY_PROPOSALS", 20),
        ("notesProposals", "NOTES_PROPOSALS", 20), ("rulesProposals", "RULES_PROPOSALS", 20)];
    let found = all.into_iter().filter_map(|(key, name, top)| Some((key.to_string(), json!(number(name)?.clamp(1, top)))));
    Value::Object(found.collect())
}

/// The old installer's own uninstall: its hook, agent link and plist.
async fn clean(ctx: &Ctx, folder: &Path) -> Result<(), String> {
    let installer = folder.join("install.py");
    let mut cmd = Command::new(ctx.tools.join("retro.sh"));
    cmd.arg("--script").arg(&installer).arg("--uninstall");
    let done = installer.is_file() && matches!(claude_cli::output(cmd, None, Duration::from_secs(60)).await, Ok((Some(0), _)));
    done.then_some(()).ok_or_else(|| "The old session notice is still there.".into())
}

/// The old job must not come back at the next login, also when the cleanup fails.
async fn keep_off(ctx: &Ctx) -> Result<(), String> {
    if plist(ctx).exists() && !launchctl(ctx, &["disable", &target(&format!("/{LABEL}"))]).await?.0 {
        return Err("Lydra could not turn off the old launchd job.".into());
    }
    Ok(())
}

/// Stops an old install whose data Lydra has already. Copies nothing and leaves Lydra's own job as it is.
async fn retire<H: Hub>(ctx: &Ctx, hub: &H, old: &Older) -> Result<(), String> {
    for name in &old.jobs {
        let name = hub::client::seg(name).map_err(|e| hub_msg(&e))?;
        hub.call("POST", &format!("/v1/jobs/{name}/disable"), json!({})).await.map_err(|e| hub_msg(&e))?;
    }
    keep_off(ctx).await?;
    if old.loaded && !launchctl(ctx, &["bootout", &target(&format!("/{LABEL}"))]).await?.0 {
        return Err("Lydra could not stop the old launchd job.".into());
    }
    clean(ctx, old.folder.as_ref().ok_or("Lydra can't find the old automation's folder.")?).await
}

pub async fn run<H: Hub>(ctx: &Ctx, hub: &H, claude: Option<&Path>) -> Result<(), String> {
    let list = || async { review::jobs(hub).await.map_err(|e| hub_msg(&e)) };
    let jobs = list().await?;
    let own = review::ours(ctx, &jobs)?;
    let old = find(ctx, &jobs).await?.ok_or("There is no older Retro on this computer.")?;
    let folder = old.folder.clone().ok_or("Lydra can't find the old automation's folder.")?;
    let running = |jobs: &[Value]| jobs.iter().any(|e| e["running"] == true && old.jobs.iter().any(|n| e["job"]["name"] == n.as_str()));
    let state = folder.join("state");
    if taken(ctx, &old) {
        if running(&jobs) {
            return Err(RUNNING.into());
        }
        drop(lock(&state)?);
        return retire(ctx, hub, &old).await;
    }
    if !folder.join("retro.py").is_file() {
        return Err("Lydra can't find the old automation's folder.".into());
    }
    // Checked before anything stops: a bootout would kill a run half way.
    if running(&jobs) {
        return Err(RUNNING.into());
    }
    drop(lock(&state)?);

    let mut disabled: Vec<&str> = vec![];
    let mut copied = None;
    let plugin_was_on = match claude {
        Some(c) => plugin::installed(c, plugin::RETRO).await?.is_some_and(|p| p.enabled),
        None => false,
    };
    let done = async {
        // 1. No new run of the old one. The plist stays, so a failure brings it back at the next login.
        for name in &old.jobs {
            let name = hub::client::seg(name).map_err(|e| hub_msg(&e))?;
            hub.call("POST", &format!("/v1/jobs/{name}/disable"), json!({})).await.map_err(|e| hub_msg(&e))?;
            disabled.push(name);
        }
        if old.loaded && !launchctl(ctx, &["bootout", &target(&format!("/{LABEL}"))]).await?.0 {
            return Err("Lydra could not stop the old launchd job.".to_string());
        }
        // 2. No run is going, and none can start.
        if running(&list().await?) {
            return Err(RUNNING.to_string());
        }
        let _held = lock(&state)?;
        // 3. and 4.
        copied = Some(copy_data(ctx, &folder)?);
        // ChatGPT and Gemini only with their commands here, as `older` of the view tells the window before the click.
        let chatgpt = codex_cli::link(ctx).is_some();
        let gemini = gemini_cli::link_any(ctx).is_some();
        review::set(ctx, &json!({ "claude": { "on": true }, "chatgpt": { "on": chatgpt }, "gemini": { "on": gemini }, "limits": old_limits(&folder) })).await?;
        let data = review::script(ctx, &["--view"], None, None).await?;
        review::turn_on(ctx, hub, claude, &own, &data, None).await
    }
    .await;
    if let Err(e) = done {
        // Lydra's own jobs are off again: `turn_on`, the last step, takes them back itself.
        if let (false, Some(c)) = (plugin_was_on, claude) {
            let _ = plugin::off(ctx, c).await;
        }
        if let Some(c) = &copied {
            c.undo(ctx);
        }
        for name in disabled {
            if hub.call("POST", &format!("/v1/jobs/{name}/enable"), json!({})).await.is_err() {
                (ctx.log)("review: could not enable the old job again");
            }
        }
        if old.loaded {
            let path = plist(ctx);
            if !launchctl(ctx, &["bootstrap", &target(""), &path.to_string_lossy()]).await.is_ok_and(|r| r.0) {
                (ctx.log)("review: the old launchd job starts again at the next login only");
            }
        }
        return Err(e);
    }
    // 5. A failure keeps the new job; the view says the old notice is still there.
    keep_off(ctx).await?;
    clean(ctx, &folder).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use hub::client::ClientErr;
    use std::sync::Mutex;

    /// The old job `retro-automation` is there; adding Lydra's job fails, the step after the old one stopped and the data moved.
    struct Stand {
        jobs: Mutex<Vec<Value>>,
    }

    impl Hub for Stand {
        async fn call(&self, method: &str, path: &str, _: Value) -> Result<Value, ClientErr> {
            let mut jobs = self.jobs.lock().unwrap();
            match (method, path) {
                ("GET", _) => return Ok(json!(*jobs)),
                ("POST", "/v1/jobs") => return Err(ClientErr::Status(500, "error".into())),
                ("POST", "/v1/jobs/retro-automation/disable") => jobs[0]["job"]["state"] = json!("disabled"),
                ("POST", "/v1/jobs/retro-automation/enable") => jobs[0]["job"]["state"] = json!("enabled"),
                _ => {}
            }
            Ok(json!({}))
        }
    }

    #[test]
    fn a_failed_take_over_leaves_the_old_install_active_and_no_lydra_job() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let (tools, home, old) = (root.join("tools"), root.join("home"), root.join("old"));
        for dir in [&tools.join("retro-data/state"), &home, &old.join("state")] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(old.join("retro.py"), "").unwrap();
        std::fs::write(old.join("state/retro-inbox.md"), "old box").unwrap();
        std::fs::write(tools.join("retro-data/state/mine"), "mine").unwrap();
        // The package's script, which the take-over asks to turn both brands on.
        std::fs::write(tools.join("retro.sh"), "#!/bin/sh\necho '{}'\n").unwrap();
        std::fs::set_permissions(tools.join("retro.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        // A `claude` that lists no plugin and accepts everything, and notes each call.
        let claude = root.join("claude");
        std::fs::write(&claude, format!("#!/bin/sh\necho \"$*\" >> '{}/calls'\n[ \"$2\" = list ] && echo '[]'\nexit 0\n", root.display())).unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        let ctx = Ctx::test(root);
        let script = old.join("retro.py").display().to_string();
        let stand = Stand { jobs: Mutex::new(vec![json!({ "job": { "name": "retro-automation", "state": "enabled", "cmd": [script] }, "running": false })]) };

        let result = tauri::async_runtime::block_on(run(&ctx, &stand, Some(&claude)));

        assert!(result.is_err());
        assert!(std::fs::read_to_string(root.join("calls")).unwrap().contains("plugin install"), "the failure came after the plugin");
        let jobs = stand.jobs.lock().unwrap();
        assert_eq!(jobs.len(), 1, "no Lydra job");
        assert_eq!(jobs[0]["job"]["state"], "enabled", "the old job runs again");
        assert_eq!(std::fs::read_to_string(tools.join("retro-data/state/mine")).unwrap(), "mine");
        assert!(!tools.join("retro-data/state/retro-inbox.md").exists());
        assert_eq!(std::fs::read_to_string(old.join("state/retro-inbox.md")).unwrap(), "old box");
        drop(jobs);

        // Data that moved once is never replaced by the old copy again: only the old job stops.
        std::fs::write(tools.join("retro-data").join(TAKEN), old.to_str().unwrap()).unwrap();
        let _ = tauri::async_runtime::block_on(run(&ctx, &stand, Some(&claude)));
        assert_eq!(stand.jobs.lock().unwrap()[0]["job"]["state"], "disabled");
        assert_eq!(std::fs::read_to_string(tools.join("retro-data/state/mine")).unwrap(), "mine");
        assert!(!tools.join("retro-data/state/retro-inbox.md").exists());
    }
}
