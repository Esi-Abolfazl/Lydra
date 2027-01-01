//! The window's Retro: the view, the calls to the package's script, and the hub jobs, one for each review.
//! A job says whether its review is on. `config.reviews` of the script follows it (`mirror`), and remembers the
//! reviews while Retro as a whole is off.
use super::{claude_cli, codex_cli, gemini_cli, plugin, takeover, Ctx, Op, CHANGING};
use hub::client::{Client, ClientErr};
use serde_json::{json, Value};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

/// One review and its hub job.
pub struct Review {
    pub mode: &'static str,
    job: &'static str,
    /// The daily one goes first: the weekly and monthly ones read what it found.
    pub time: &'static str,
    /// The key of `Schedule` that holds its day, and the first day.
    on_day: Option<(&'static str, u8)>,
}

pub const REVIEWS: [Review; 4] = [
    Review { mode: "daily", job: "retro", time: "10:37", on_day: None },
    Review { mode: "weekly", job: "retro-weekly", time: "10:47", on_day: Some(("weekdays", 1)) },
    Review { mode: "monthly", job: "retro-monthly", time: "10:57", on_day: Some(("monthDays", 1)) },
    Review { mode: "upkeep", job: "retro-upkeep", time: "11:37", on_day: Some(("weekdays", 1)) },
];

/// The four jobs as the hub has them, in the order of `REVIEWS`.
pub type Own<'a> = [Option<&'a Value>; 4];

impl Review {
    fn path(&self) -> String {
        format!("/v1/jobs/{}", self.job)
    }

    /// The day and time, each as given, else as the job has it, else the first one.
    fn schedule(&self, job: Option<&Value>, day: Option<u8>, time: Option<&str>) -> Value {
        let now = job.map_or(&Value::Null, |j| &j["job"]["schedule"]);
        let time = time.or(now["at"][0].as_str()).unwrap_or(self.time);
        let mut out = json!({ "at": [time] });
        if let Some((key, first)) = self.on_day {
            out[key] = json!([day.map(u64::from).or(now[key][0].as_u64()).unwrap_or(first.into())]);
        }
        out
    }

    /// Whether a job of this review has its day. Without it, the hub runs a monthly review every day.
    fn has_day(&self, job: &Value) -> bool {
        let now = &job["job"]["schedule"];
        self.on_day.is_none_or(|(key, _)| now["every"].is_string() || now[key][0].is_u64())
    }
}

fn review_of(mode: &str) -> Result<usize, String> {
    REVIEWS.iter().position(|r| r.mode == mode).ok_or_else(|| "Choose daily, weekly, monthly or upkeep.".into())
}

/// Long enough for every call a run may make, for both brands.
const JOB_TIMEOUT: u64 = 129_600;
const LIMIT: Duration = Duration::from_secs(30);
const PREVIEW_LIMIT: Duration = Duration::from_secs(60);
const NOT_HERE: &str = "Retro is not on this computer yet. Enable it first.";
const NO_CLAUDE: &str = "Claude reviews need the claude command on this computer.";
const NO_CODEX: &str = "ChatGPT reviews need the codex command on this computer.";
const NO_GEMINI: &str = "Gemini reviews need the gemini or agy command on this computer.";
const NO_COMMAND: &str = "Retro needs the claude, codex, gemini or agy command on this computer.";
const ONE_STAYS: &str = "Keep one review on, or disable Retro.";
const UPDATES: &str = "Retro updates itself first. Try again in a few minutes.";
const OLD_HUB: &str = "The background hub is still on an older version. Try again in a minute.";
const NO_START: &str = "Retro did not start. Try again.";
const OLD_ACTIVE: &str = "The old automation is active again. It uses your Claude plan too.";
const OLD_NOTICE: &str = "The old session notice is still there.";

/// The hub as the tool code sees it: lydrad with the owner token, or a stand-in in the test.
pub trait Hub {
    async fn call(&self, method: &str, path: &str, body: Value) -> Result<Value, ClientErr>;
}

impl Hub for Client {
    async fn call(&self, method: &str, path: &str, body: Value) -> Result<Value, ClientErr> {
        match method {
            "GET" => self.get(path).await,
            "POST" => self.post(path, body).await,
            "PUT" => self.put(path, body).await,
            _ => self.delete(path).await,
        }
    }
}

pub fn hub_msg(e: &ClientErr) -> String {
    crate::hub_view::client_msg(e)
}

pub async fn jobs<H: Hub>(hub: &H) -> Result<Vec<Value>, ClientErr> {
    Ok(hub.call("GET", "/v1/jobs", Value::Null).await?.as_array().cloned().unwrap_or_default())
}

fn command(ctx: &Ctx) -> String {
    ctx.tools.join("retro.sh").to_string_lossy().into_owned()
}

/// Lydra's own jobs. A job of such a name that runs something else is never touched.
pub fn ours<'a>(ctx: &Ctx, jobs: &'a [Value]) -> Result<Own<'a>, String> {
    let mut own = [None; 4];
    for (i, r) in REVIEWS.iter().enumerate() {
        let Some(entry) = jobs.iter().find(|e| e["job"]["name"] == r.job) else { continue };
        let cmd = &entry["job"]["cmd"];
        let same = *cmd == json!([command(ctx), "--job", r.mode]) || (i == 0 && *cmd == json!([command(ctx), "--job"]));
        if !same || entry["job"]["state"] == "pending" {
            return Err(format!("Another job has the name {}, which Lydra needs. Remove it in Jobs, or add it again under another name.", r.job));
        }
        own[i] = Some(entry);
    }
    Ok(own)
}

fn job_on(job: Option<&Value>) -> bool {
    job.is_some_and(|j| j["job"]["state"] == "enabled")
}

/// Retro as a whole is on while one of its reviews is.
fn any_on(own: &Own) -> bool {
    own.iter().any(|j| job_on(*j))
}

/// The daily job of before the split, which runs every review that is due.
fn whole(own: &Own) -> bool {
    own[0].is_some_and(|j| j["job"]["cmd"].as_array().map(Vec::len) == Some(2))
}

/// Whether the installed package can run one review by itself (Retro 1.3).
fn splits(data: &Value) -> bool {
    data["jobs"].is_array()
}

/// The reviews that are on, or come on with Retro, from the script's config.
fn chosen(data: &Value) -> [bool; 4] {
    REVIEWS.each_ref().map(|r| data["config"]["reviews"][r.mode].as_bool().unwrap_or(r.mode != "upkeep"))
}

/// Adds the job of one review, or brings the one it has up to date, then enables it when `on`. It starts only after
/// the hub answered with its day: a lydrad from before `monthDays` drops it and would run the review every day.
/// Only the owner token may add a job (ADR 0002): `JobSpec` has no `state`.
#[allow(clippy::too_many_arguments)]
async fn place<H: Hub>(ctx: &Ctx, hub: &H, r: &Review, job: Option<&Value>, cmd: Value, day: Option<u8>, time: Option<&str>, on: bool) -> Result<(), String> {
    let schedule = (job.is_none_or(|j| !r.has_day(j)) || day.is_some() || time.is_some()).then(|| r.schedule(job, day, time));
    let made = match job {
        None => {
            let body = json!({ "name": r.job, "schedule": schedule, "cmd": cmd, "timeoutSecs": JOB_TIMEOUT, "state": "disabled" });
            hub.call("POST", "/v1/jobs", body).await.map(Some)
        }
        Some(j) if schedule.is_none() && j["job"]["cmd"] == cmd => Ok(None),
        Some(_) => {
            let mut body = json!({ "cmd": cmd });
            if let Some(s) = schedule {
                body["schedule"] = s;
            }
            hub.call("PUT", &r.path(), body).await.map(Some)
        }
    }
    .map_err(|e| hub_msg(&e))?;
    if made.is_some_and(|made| !r.has_day(&made)) {
        (ctx.log)(&format!("review: lydrad does not know the day of {}", r.job));
        if job.is_none() {
            // It is disabled, so one that stays does no harm: `split` finishes it.
            let _ = hub.call("DELETE", &r.path(), Value::Null).await;
        }
        return Err(OLD_HUB.into());
    }
    if on && !job_on(job) {
        hub.call("POST", &format!("{}/enable", r.path()), json!({})).await.map_err(|e| hub_msg(&e))?;
    }
    Ok(())
}

/// Gives each review its own job, once the package can run them one by one. The daily job's command changes last: until
/// then it still runs every review, and the script starts no review twice on one day.
async fn split<H: Hub>(ctx: &Ctx, hub: &H, own: &Own<'_>, data: &Value) -> Result<(), String> {
    let want = chosen(data);
    for (i, r) in REVIEWS.iter().enumerate().skip(1).filter(|(i, _)| want[*i]) {
        place(ctx, hub, r, own[i], json!([command(ctx), "--job", r.mode]), None, None, true).await?;
    }
    place(ctx, hub, &REVIEWS[0], own[0], json!([command(ctx), "--job", REVIEWS[0].mode]), None, None, false).await
}

/// Gives a job its day back, when an older program or lydrad wrote its schedule without it. Says whether one needed it.
async fn repair<H: Hub>(ctx: &Ctx, hub: &H, own: &Own<'_>) -> Result<bool, String> {
    let mut any = false;
    for (r, job) in REVIEWS.iter().zip(own) {
        if let Some(j) = job.filter(|j| !r.has_day(j)) {
            place(ctx, hub, r, *job, j["job"]["cmd"].clone(), None, None, false).await?;
            any = true;
        }
    }
    Ok(any)
}

/// Writes which reviews are on into the script's config, when a job was changed in Jobs. Says whether it wrote.
async fn mirror(ctx: &Ctx, own: &Own<'_>, data: &Value) -> Result<bool, String> {
    let on = own.map(job_on);
    if on == chosen(data) {
        return Ok(false);
    }
    let reviews: serde_json::Map<String, Value> = REVIEWS.iter().zip(on).map(|(r, on)| (r.mode.into(), json!(on))).collect();
    set(ctx, &json!({ "reviews": reviews })).await.map(|_| true)
}

/// Turns off every review. A run that is going on ends when `stop` is set.
async fn all_off<H: Hub>(hub: &H, own: &Own<'_>, stop: bool) -> Result<(), String> {
    // All of them first: a review that waits for a stopped one must not start.
    for (r, _) in REVIEWS.iter().zip(own).filter(|(_, j)| job_on(**j)) {
        hub.call("POST", &format!("{}/disable", r.path()), json!({})).await.map_err(|e| hub_msg(&e))?;
    }
    if stop { stop_all(hub, own).await } else { Ok(()) }
}

/// Stops each review that runs or waits for another one. The waiting ones go first, so none takes the freed place.
async fn stop_all<H: Hub>(hub: &H, own: &Own<'_>) -> Result<(), String> {
    let started = |j: &Value| j["run"]["lastRunAt"].as_str().unwrap_or_default().to_string();
    let mut all: Vec<(&Review, &Value)> = REVIEWS.iter().zip(own).filter_map(|(r, j)| j.map(|j| (r, j))).filter(|(_, j)| j["running"] == true).collect();
    all.sort_by_key(|(_, j)| std::cmp::Reverse(started(j)));
    for (r, _) in all {
        match hub.call("POST", &format!("{}/stop", r.path()), json!({})).await {
            Ok(_) | Err(ClientErr::Status(409, _)) => {}
            Err(e) => return Err(hub_msg(&e)),
        }
    }
    Ok(())
}

pub fn private_dir(dir: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(dir)
        .and_then(|()| std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)))
        .map_err(|e| format!("Lydra could not make its folder ({:?}).", e.kind()))
}

pub fn data_dir(ctx: &Ctx) -> std::path::PathBuf {
    ctx.tools.join("retro-data")
}

/// One call of the script. Its stdout is JSON; exit 2 carries a sentence for the user. `old` points it at another
/// install's folder, to read it.
pub async fn script(ctx: &Ctx, args: &[&str], input: Option<Vec<u8>>, old: Option<&Path>) -> Result<Value, String> {
    let mut cmd = Command::new(ctx.tools.join("retro.sh"));
    cmd.args(args).env_remove("LYDRA_RETRO_HOME");
    if let Some(folder) = old {
        cmd.env("LYDRA_RETRO_HOME", folder);
    }
    let limit = if args[0] == "--preview" { PREVIEW_LIMIT } else { LIMIT };
    let answer = |out: &[u8]| serde_json::from_slice::<Value>(out).ok();
    let why = match claude_cli::output(cmd, input, limit).await {
        Ok((Some(0), out)) => match answer(&out) {
            Some(v) => return Ok(v),
            None => "gave no JSON".to_string(),
        },
        Ok((code, out)) => match (code, answer(&out).and_then(|v| v["error"].as_str().map(String::from))) {
            (Some(2), Some(sentence)) => return Err(sentence),
            _ => format!("ended with {code:?}"),
        },
        Err(e) => e.to_string(),
    };
    // The command name only: arguments and output can hold text from sessions.
    (ctx.log)(&format!("review: {} {why}", args[0]));
    Err("Retro did not answer. Try again.".into())
}

fn id(id: &str) -> Result<&str, String> {
    (id.len() == 6 && id.bytes().all(|c| c.is_ascii_hexdigit())).then_some(id).ok_or_else(|| "That proposal id is not valid.".into())
}

fn check_time(time: &str) -> Result<(), String> {
    hub::jobs::parse_at(time).map(|_| ()).map_err(|_| "Use a time like 10:37.".into())
}

/// Whose proposal an action is for.
fn brand(by: &str) -> Result<&str, String> {
    matches!(by, "claude" | "chatgpt" | "gemini").then_some(by).ok_or_else(|| "Choose Claude, ChatGPT or Gemini.".into())
}

/// Keeps `<tools>/lydra` on this app's own command line tool: a review sends its notices with it.
fn link_own(ctx: &Ctx) {
    let beside = std::env::current_exe().ok().map(|exe| exe.with_file_name("lydra-cli"));
    if let Some(cli) = beside.into_iter().chain(["/usr/bin/lydra-cli".into()]).find(|p| p.is_file()) {
        claude_cli::keep(ctx, "lydra", cli);
    }
}

/// The commands, each with its link under `<tools>` brought up to date: the job runs through the links.
fn commands(ctx: &Ctx) -> (Option<std::path::PathBuf>, Option<std::path::PathBuf>, Option<std::path::PathBuf>) {
    link_own(ctx);
    (claude_cli::link(ctx), codex_cli::link(ctx), gemini_cli::link_any(ctx))
}

/// Refuses when no command is there. `claude`, when there is one, gets the plugin.
pub fn any_command(ctx: &Ctx) -> Result<Option<std::path::PathBuf>, String> {
    match commands(ctx) {
        (None, None, None) => Err(NO_COMMAND.into()),
        (claude, _, _) => Ok(claude),
    }
}

pub async fn set(ctx: &Ctx, patch: &Value) -> Result<Value, String> {
    private_dir(&data_dir(ctx))?;
    script(ctx, &["--set"], Some(patch.to_string().into_bytes()), None).await
}

/// Starts the script in a process group of its own, so neither this call nor quitting Lydra ends it half way.
/// Returns once the script says it started or refused; how it ends shows in the view.
async fn apply(ctx: &Ctx, id: &str, by: &str) -> Result<(), String> {
    let mut child = Command::new(ctx.tools.join("retro.sh"))
        .args(["--apply", id, "--by", by])
        .env_remove("LYDRA_RETRO_HOME")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map_err(|_| NO_START)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(NO_START)?).lines();
    let first = tokio::time::timeout(LIMIT, lines.next_line()).await;
    tauri::async_runtime::spawn(async move {
        // Read to the end, so the script never writes to a closed pipe while Lydra runs.
        while let Ok(Some(_)) = lines.next_line().await {}
        child.wait().await
    });
    let answer: Value = first.ok().and_then(Result::ok).flatten().and_then(|l| serde_json::from_str(&l).ok()).unwrap_or_default();
    match (answer["started"] == true, answer["error"].as_str()) {
        (true, _) => Ok(()),
        (_, Some(sentence)) => Err(sentence.into()),
        _ => Err(NO_START.into()),
    }
}

/// The newest run of each brand.
fn newest(view: &Value) -> [Value; 3] {
    ["claude", "chatgpt", "gemini"].map(|by| view[by]["runs"][0]["id"].clone())
}

/// Waits until the run the hub just started shows in the script's own record, so the window never offers a second one.
async fn started(ctx: &Ctx, last: &[Value; 3]) {
    for _ in 0..20 {
        match script(ctx, &["--view"], None, None).await {
            Ok(v) if v["running"].is_null() && newest(&v) == *last => tokio::time::sleep(Duration::from_millis(500)).await,
            _ => return,
        }
    }
}

/// Plugin (when there is a `claude`), then the job of each chosen review. A failure takes back what was off before.
/// `data`: the script's view. `time`: of the daily review.
pub async fn turn_on<H: Hub>(ctx: &Ctx, hub: &H, claude: Option<&Path>, own: &Own<'_>, data: &Value, time: Option<&str>) -> Result<(), String> {
    let was_on = match claude {
        Some(c) => plugin::installed(c, plugin::RETRO).await?.is_some_and(|p| p.enabled),
        None => false,
    };
    let mut touched = vec![];
    let done = async {
        if let Some(c) = claude {
            plugin::on(ctx, c, plugin::RETRO).await?;
        }
        // A package from before the split has one job, which runs every review.
        let split = splits(data);
        let want = if split { chosen(data) } else { [true, false, false, false] };
        let cmd = |r: &Review| if split { json!([command(ctx), "--job", r.mode]) } else { json!([command(ctx), "--job"]) };
        // Every job is there before one is enabled, so a hub that goes down in between leaves none on by itself.
        // A daily job that is on now runs every review: it changes last, as in `split`.
        let daily_on = job_on(own[0]);
        for (i, r) in REVIEWS.iter().enumerate().filter(|(i, _)| want[*i] || (*i == 0 && time.is_some())) {
            if i == 0 && daily_on {
                continue;
            }
            touched.push(i);
            place(ctx, hub, r, own[i], cmd(r), None, time.filter(|_| i == 0), false).await?;
        }
        for (_, r) in REVIEWS.iter().enumerate().filter(|(i, _)| want[*i] && !job_on(own[*i])) {
            hub.call("POST", &format!("{}/enable", r.path()), json!({})).await.map_err(|e| hub_msg(&e))?;
        }
        if daily_on {
            touched.push(0);
            place(ctx, hub, &REVIEWS[0], own[0], cmd(&REVIEWS[0]), None, time, false).await?;
        }
        Ok(())
    }
    .await;
    if done.is_err() {
        for i in touched {
            let path = REVIEWS[i].path();
            let Some(j) = own[i] else {
                let _ = hub.call("DELETE", &path, Value::Null).await;
                continue;
            };
            if !job_on(own[i]) {
                let _ = hub.call("POST", &format!("{path}/disable"), json!({})).await;
            }
            let _ = hub.call("PUT", &path, json!({ "schedule": j["job"]["schedule"], "cmd": j["job"]["cmd"] })).await;
        }
    }
    if let (true, false, Some(c)) = (done.is_err(), was_on, claude) {
        let _ = plugin::off(ctx, c).await;
    }
    done
}

/// How often Retro was turned off, for an enable that still downloads.
pub static OFFS: AtomicU64 = AtomicU64::new(0);

/// The package is here already.
async fn enable<H: Hub>(ctx: &Ctx, hub: &H, patch: Option<Value>, time: Option<String>) -> Result<(), String> {
    if let Some(t) = &time {
        check_time(t)?;
    }
    let claude = any_command(ctx)?;
    let jobs = jobs(hub).await.map_err(|e| hub_msg(&e))?;
    let own = ours(ctx, &jobs)?;
    if let Some(old) = takeover::find(ctx, &jobs).await? {
        if old.active() || !takeover::taken(ctx, &old) {
            return Err("An older Retro runs on this computer. Choose Move it to Lydra first.".into());
        }
    }
    private_dir(&data_dir(ctx))?;
    let mut before = Value::Null;
    if let Some(p) = patch {
        if !p["reviews"].is_null() {
            before = script(ctx, &["--view"], None, None).await?["config"]["reviews"].take();
        }
        set(ctx, &p).await?;
    }
    let data = script(ctx, &["--view"], None, None).await?;
    let done = turn_on(ctx, hub, claude.as_deref().filter(|_| on(&data).0), &own, &data, time.as_deref()).await;
    if done.is_err() && !before.is_null() {
        // The reviews remembered for the next enable stay as they were.
        let _ = set(ctx, &json!({ "reviews": before })).await;
    }
    done
}

/// One of Lydra's own jobs is there and enabled.
pub async fn enabled<H: Hub>(ctx: &Ctx, hub: &H) -> Result<bool, String> {
    let jobs = jobs(hub).await.map_err(|e| hub_msg(&e))?;
    Ok(any_on(&ours(ctx, &jobs)?))
}

/// One review's switch, day and time. Its job says whether it is on; a review that was never on gets its job here.
async fn change<H: Hub>(ctx: &Ctx, hub: &H, mode: &str, on: Option<bool>, day: Option<u8>, time: Option<&str>) -> Result<(), String> {
    let i = review_of(mode)?;
    let r = &REVIEWS[i];
    if let Some(t) = time {
        check_time(t)?;
    }
    match (day, r.on_day) {
        (Some(d), Some((key, _))) if (1..=if key == "weekdays" { 7 } else { 31 }).contains(&d) => {}
        (None, _) => {}
        _ => return Err("That day is not valid for this review.".into()),
    }
    let jobs = jobs(hub).await.map_err(|e| hub_msg(&e))?;
    let own = ours(ctx, &jobs)?;
    let data = script(ctx, &["--view"], None, None).await?;
    // Only the daily time can change before the split.
    if (!splits(&data) || (any_on(&own) && whole(&own))) && (i > 0 || on.is_some()) {
        return Err(UPDATES.into());
    }
    let retro_on = any_on(&own);
    let mut now = if retro_on { own.map(job_on) } else { chosen(&data) };
    now[i] = on.unwrap_or(now[i]);
    if now == [false; 4] {
        return Err(ONE_STAYS.into());
    }
    // While Retro is off, the switch only says what comes on with it.
    let runs = retro_on && now[i];
    let cmd = own[i].map_or_else(|| json!([command(ctx), "--job", r.mode]), |j| j["job"]["cmd"].clone());
    place(ctx, hub, r, own[i], cmd, day, time, runs).await?;
    if !runs && job_on(own[i]) {
        hub.call("POST", &format!("{}/disable", r.path()), json!({})).await.map_err(|e| hub_msg(&e))?;
    }
    match on {
        Some(on) => set(ctx, &json!({ "reviews": { r.mode: on } })).await.map(drop),
        None => Ok(()),
    }
}

/// `reviews` of the view: each review's switch, day, time and next run. Null while the package runs them all in one job.
fn reviews(own: &Own, data: &Value) -> Value {
    if !splits(data) || (any_on(own) && whole(own)) {
        return Value::Null;
    }
    let retro_on = any_on(own);
    let chosen = chosen(data);
    REVIEWS.iter().enumerate().map(|(i, r)| {
        let schedule = r.schedule(own[i], None, None);
        let runs = job_on(own[i]);
        json!({
            "mode": r.mode, "on": if retro_on { runs } else { chosen[i] }, "time": schedule["at"][0],
            "day": r.on_day.map(|(key, _)| schedule[key][0].clone()),
            "nextRunAt": own[i].filter(|_| runs).map(|j| j["run"]["nextRunAt"].clone()),
            // Its job runs: it reads sessions, or it waits until another review ends.
            "running": own[i].is_some_and(|j| j["running"] == true),
        })
    }).collect()
}

/// The install the user asked for without opening Retro's page. Next to an older Retro it only downloads: the page
/// then offers to move that one, and starts no second job.
/// `still`: the user has not turned it off while it downloaded.
pub async fn install<H: Hub>(ctx: &Ctx, hub: &H, still: impl Fn() -> bool) -> Result<(), String> {
    plugin::ensure(ctx, plugin::RETRO).await?;
    let _one = CHANGING.lock().await;
    let jobs = jobs(hub).await.map_err(|e| hub_msg(&e))?;
    if !still() || takeover::find(ctx, &jobs).await?.is_some_and(|old| old.active() || !takeover::taken(ctx, &old)) {
        return Ok(());
    }
    // Never set up: each brand whose command is here reviews its own sessions. Retro's page shows all and turns any off.
    let fresh = !data_dir(ctx).join("config.json").exists();
    let (claude, codex, gemini) = commands(ctx);
    let initial = fresh.then(|| json!({
        "claude": { "on": claude.is_some() },
        "chatgpt": { "on": codex.is_some() },
        "gemini": { "on": gemini.is_some() },
    }));
    enable(ctx, hub, initial, None).await
}

/// Jobs first, so no run starts without its skill. A run that is going on stops too. All data stays.
async fn disable<H: Hub>(ctx: &Ctx, hub: &H) -> Result<(), String> {
    let jobs = jobs(hub).await.map_err(|e| hub_msg(&e))?;
    all_off(hub, &ours(ctx, &jobs)?, true).await?;
    let Some(claude) = claude_cli::link(ctx) else {
        plugin::forget(ctx);
        return Ok(());
    };
    let Err(e) = plugin::off(ctx, &claude).await else { return Ok(()) };
    // A broken `claude` is no news to someone whose Claude reviews are off.
    match script(ctx, &["--view"], None, None).await {
        Ok(view) if !on(&view).0 => {
            (ctx.log)(&format!("review: {e}"));
            Ok(())
        }
        _ => Err(e),
    }
}

/// Whether each brand reviews, from the script's config. Without one, as a missing key: Claude on, ChatGPT and Gemini off.
fn on(view: &Value) -> (bool, bool, bool) {
    (
        view["config"]["claude"]["on"] != false,
        view["config"]["chatgpt"]["on"] == true,
        view["config"]["gemini"]["on"] == true,
    )
}

pub const CLAUDE_MODELS: [(&str, &str); 4] = [("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"), ("fable", "Fable")];
pub use gemini_cli::GEMINI_MODELS;

/// `brands` of the view: each brand's sign-in, and its problem when it is on. ChatGPT off starts no `codex`.
async fn brands(ctx: &Ctx, view: &Value, claude: Option<&Path>, codex: Option<&Path>, gemini: Option<&Path>) -> Value {
    let (claude_on, chatgpt_on, gemini_on) = on(view);
    let claude_side = async {
        // Claude Code has no list to check a model against: a full name is as good as an alias.
        match claude {
            Some(c) => (claude_cli::signed_in(c).await, None),
            None => (None, claude_on.then(|| NO_CLAUDE.to_string())),
        }
    };
    let chatgpt_side = async {
        if !chatgpt_on {
            return (None, None);
        }
        let (signed_in, problem) = chatgpt(view, codex).await;
        // Said only when it matters: a session waits, or the last run failed for this.
        let last = &view["chatgpt"]["runs"][0];
        let matters = problem.as_ref().is_some_and(|p| {
            let failed = |e: &str| e == p.as_str() || (codex.is_none() && e.contains("codex command"));
            last["sessionsWaiting"].as_u64() > Some(0) || (last["result"] == "failed" && last["error"].as_str().is_some_and(failed))
        });
        (signed_in, problem.filter(|_| matters))
    };
    let gemini_side = async {
        if !gemini_on {
            return (None, None);
        }
        match gemini {
            Some(_) => (gemini_cli::signed_in(ctx), None),
            None => (None, Some(NO_GEMINI.to_string())),
        }
    };
    let (c, g, m) = tokio::join!(claude_side, chatgpt_side, gemini_side);
    json!({
        "claude": { "signedIn": c.0, "problem": c.1 },
        "chatgpt": { "signedIn": g.0, "problem": g.1 },
        "gemini": { "signedIn": m.0, "problem": m.1 },
    })
}

async fn chatgpt(view: &Value, codex: Option<&Path>) -> (Option<bool>, Option<String>) {
    let Some(codex) = codex else { return (None, Some(NO_CODEX.into())) };
    let signed_in = codex_cli::signed_in(codex).await;
    // Signed out, or a list that cannot be read, says nothing about the plan.
    if signed_in == Some(false) {
        return (signed_in, None);
    }
    let Some(models) = codex_cli::models(codex).await else { return (signed_in, None) };
    let model = view["config"]["chatgpt"]["model"].as_str().unwrap_or("sol");
    let offered = match model {
        "sol" => codex_cli::sol(&models).is_some(),
        _ => models.iter().any(|m| m["id"] == model),
    };
    let name = if model == "sol" { "Sol" } else { model };
    (signed_in, (!offered).then(|| format!("{name} is not on your ChatGPT plan. Choose another model in Setup.")))
}

/// What Setup can choose from. Claude's and Gemini's lists are fixed: their aliases follow new versions.
async fn models(ctx: &Ctx) -> Value {
    let claude = claude_cli::link(ctx);
    let codex = codex_cli::link(ctx);
    let gemini = gemini_cli::link_any(ctx);
    let claude_side = async {
        match &claude {
            Some(c) => claude_cli::signed_in(c).await,
            None => None,
        }
    };
    let codex_side = async {
        match &codex {
            Some(c) => tokio::join!(codex_cli::signed_in(c), codex_cli::models(c)),
            None => (None, None),
        }
    };
    let (claude_in, (codex_in, listed)) = tokio::join!(claude_side, codex_side);
    let gemini_in = gemini.as_ref().and_then(|_| gemini_cli::signed_in(ctx));
    let listed = listed.unwrap_or_default();
    let fixed: Vec<Value> =
        CLAUDE_MODELS.iter().map(|(id, name)| json!({ "id": id, "name": name, "efforts": ["low", "medium", "high"] })).collect();
    let fixed_gemini: Vec<Value> =
        GEMINI_MODELS.iter().map(|(id, name)| json!({ "id": id, "name": name, "efforts": ["low", "medium", "high"] })).collect();
    json!({
        "claude": { "found": claude.is_some(), "signedIn": claude_in, "models": fixed },
        "chatgpt": { "found": codex.is_some(), "signedIn": codex_in, "models": listed, "sol": codex_cli::sol(&listed) },
        "gemini": { "found": gemini.is_some(), "signedIn": gemini_in, "models": fixed_gemini },
    })
}

/// The hub's jobs, after `split` and `mirror` when Retro is on. A step that fails is tried again with the next view.
/// Also gives the script's view, when it was read and still holds.
async fn settle<H: Hub>(ctx: &Ctx, hub: &H, may_act: bool) -> Result<(Vec<Value>, Option<Value>), ClientErr> {
    let list = jobs(hub).await?;
    let Some(own) = ours(ctx, &list).ok().filter(|own| may_act && any_on(own)) else { return Ok((list, None)) };
    let Ok(data) = script(ctx, &["--view"], None, None).await else { return Ok((list, None)) };
    // A config that cannot be read says nothing about the reviews.
    if !splits(&data) || data["config"]["reviews"].is_null() {
        return Ok((list, Some(data)));
    }
    let done = if whole(&own) {
        split(ctx, hub, &own, &data).await.map(|()| true)
    } else {
        match repair(ctx, hub, &own).await {
            Ok(false) => mirror(ctx, &own, &data).await,
            other => other,
        }
    };
    match done {
        Ok(false) => Ok((list, Some(data))),
        Ok(true) => Ok((jobs(hub).await?, None)),
        Err(e) => {
            (ctx.log)(&format!("review: {e}"));
            Ok((list, Some(data)))
        }
    }
}

/// Reads everything fresh. It changes four things: the jobs whose plugin was turned off in Claude are turned off too,
/// `<tools>/claude` and `<tools>/codex` follow a moved command, a Retro with one job for every review gets one for
/// each, and the script's config follows a job that was changed in Jobs.
async fn view<H: Hub>(ctx: &Ctx, hub: Result<H, String>, may_act: bool) -> Value {
    let mut out = json!({ "state": "missing", "problem": null, "version": null, "time": null, "nextRunAt": null, "reviews": null,
        "brands": {
            "claude": { "signedIn": null, "problem": null },
            "chatgpt": { "signedIn": null, "problem": null },
            "gemini": { "signedIn": null, "problem": null },
        },
        "older": null, "data": null });
    let Some(version) = plugin::version(ctx, plugin::RETRO) else {
        // The window says so, because then Lydra offers to move it and not to start a second one.
        if let Ok(jobs) = async { jobs(&hub?).await.map_err(|e| hub_msg(&e)) }.await {
            if let Ok(Some(old)) = takeover::find(ctx, &jobs).await {
                out["older"] = json!({ "folder": old.folder, "proposals": 0, "saved": 0, "answers": 0, "reviewed": 0, "chatgpt": false, "gemini": false });
            }
        }
        return out;
    };
    out["version"] = json!(version);
    let (claude, codex, gemini) = commands(ctx);
    // The script's view, when `settle` or the plugin check below read it already.
    let mut mine = None;
    let found = match hub {
        Ok(hub) => settle(ctx, &hub, may_act).await.map(|(jobs, data)| {
            mine = data;
            (hub, jobs)
        }).map_err(|e| (!matches!(e, ClientErr::Down)).then(|| hub_msg(&e))),
        Err(e) => Err(Some(e)),
    };
    let mut old_folder = None;
    let mut own_jobs = vec![];
    let state = match found {
        Err(problem) => {
            out["problem"] = json!(problem);
            "needsHub"
        }
        Ok(_) if claude.is_none() && codex.is_none() && gemini.is_none() => "needsClaude",
        Ok((hub, jobs)) => {
            let own = ours(ctx, &jobs).unwrap_or_else(|e| {
                out["problem"] = json!(e);
                [None; 4]
            });
            let mut enabled = any_on(&own);
            if let Some(j) = own[0] {
                out["time"] = j["job"]["schedule"]["at"][0].clone();
            }
            if let (true, Some(claude)) = (enabled && may_act, &claude) {
                if mine.is_none() {
                    mine = script(ctx, &["--view"], None, None).await.ok();
                }
                // The plugin is Claude's part: with that brand off, or unknown, it is left alone.
                if let Some((true, chatgpt_on, gemini_on)) = mine.as_ref().map(on) {
                    if !plugin::added(ctx) {
                        plugin::add_late(ctx, claude).await;
                    } else if plugin::is_off(claude).await {
                        // Removing the plugin never stops ChatGPT or Gemini reviews.
                        if !chatgpt_on && !gemini_on {
                            enabled = all_off(&hub, &own, false).await.is_err();
                        } else {
                            match set(ctx, &json!({ "claude": { "on": false } })).await {
                                Ok(_) => {
                                    plugin::forget(ctx);
                                    mine = None;
                                }
                                Err(e) => (ctx.log)(&format!("review: {e}")),
                            }
                        }
                    }
                }
            }
            if enabled {
                // Times in UTC, so the first by name is the first in time.
                let next = own.iter().flatten().filter(|j| job_on(Some(j))).filter_map(|j| j["run"]["nextRunAt"].as_str()).min();
                out["nextRunAt"] = json!(next);
            }
            let known = own.iter().any(Option::is_some);
            let state = match takeover::find(ctx, &jobs).await {
                Err(e) => {
                    out["problem"] = json!(e);
                    if enabled { "on" } else { "older" }
                }
                Ok(Some(old)) => {
                    // `chatgpt` and `gemini`: whether the take-over turns those reviews on.
                    out["older"] = json!({ "folder": old.folder, "proposals": 0, "saved": 0, "answers": 0, "reviewed": 0,
                        "chatgpt": codex.is_some(), "gemini": gemini.is_some() });
                    if enabled || takeover::taken(ctx, &old) {
                        out["problem"] = json!(if old.active() { OLD_ACTIVE } else { OLD_NOTICE });
                        if enabled { "on" } else { "disabled" }
                    } else {
                        old_folder = old.folder;
                        "older"
                    }
                }
                Ok(None) if enabled => "on",
                Ok(None) if known => "disabled",
                Ok(None) => "new",
            };
            own_jobs = jobs;
            state
        }
    };
    out["state"] = json!(state);
    // With an older install and no folder to read, Lydra's own data would look like the old one's.
    if state != "older" || old_folder.is_some() {
        let data = match mine.filter(|_| old_folder.is_none()) {
            Some(data) => Ok(data),
            None => script(ctx, &["--view"], None, old_folder.as_deref()).await,
        };
        match data {
            Ok(mut data) => {
                if state == "older" {
                    // Lydra's script read the folder, so its own defaults stand where the old script had others.
                    if let (Some(Value::Object(old)), Some(now)) = (old_folder.as_deref().map(takeover::old_limits), data["config"]["limits"].as_object_mut()) {
                        now.extend(old);
                    }
                    for (key, from) in [("proposals", "proposals"), ("saved", "saved"), ("answers", "answered")] {
                        out["older"][key] = json!(data["claude"][from].as_array().map_or(0, Vec::len));
                    }
                    out["older"]["reviewed"] = data["claude"]["reviewed"].clone();
                }
                if out["problem"].is_null() {
                    out["problem"] = data["problem"].clone();
                }
                if let Ok(own) = ours(ctx, &own_jobs) {
                    out["reviews"] = reviews(&own, &data);
                }
                out["data"] = data;
            }
            Err(e) => out["problem"] = json!(e),
        }
    }
    out["brands"] = brands(ctx, &out["data"], claude.as_deref(), codex.as_deref(), gemini.as_deref()).await;
    out
}

pub async fn run<H: Hub>(ctx: &Ctx, hub: &(dyn Fn() -> Result<H, String> + Sync), op: Op) -> Result<Value, String> {
    let installed = || plugin::version(ctx, plugin::RETRO).ok_or_else(|| NOT_HERE.to_string());
    match op {
        Op::View => {
            let held = CHANGING.try_lock();
            return Ok(view(ctx, hub(), held.is_ok()).await);
        }
        Op::Models => return Ok(models(ctx).await),
        Op::Preview => {
            installed()?;
            return script(ctx, &["--preview"], None, None).await;
        }
        Op::Download => plugin::ensure(ctx, plugin::RETRO).await?,
        Op::Set { patch } => {
            installed()?;
            let _one = CHANGING.lock().await;
            // Claude turned on while the reviews run needs its plugin first; a failure leaves the switch off.
            if patch["claude"]["on"] == true {
                if let Some(claude) = claude_cli::link(ctx) {
                    if !on(&script(ctx, &["--view"], None, None).await?).0 {
                        let jobs = jobs(&hub()?).await.map_err(|e| hub_msg(&e))?;
                        if any_on(&ours(ctx, &jobs)?) {
                            plugin::on(ctx, &claude, plugin::RETRO).await?;
                        }
                    }
                }
            }
            return set(ctx, &patch).await;
        }
        Op::Note { id: n, words, by } => {
            installed()?;
            script(ctx, &["--note", id(&n)?, "--by", brand(&by)?], Some(words.into_bytes()), None).await?;
        }
        Op::Drop { id: n, by } => {
            installed()?;
            script(ctx, &["--drop", id(&n)?, "--by", brand(&by)?], None, None).await?;
        }
        Op::Undo { id: n, by } => {
            installed()?;
            script(ctx, &["--undo", id(&n)?, "--by", brand(&by)?], None, None).await?;
        }
        Op::Apply { id: n, by } => {
            installed()?;
            // The proposal's own brand does the edit, also when that brand is off now.
            match brand(&by)? {
                "claude" => claude_cli::link(ctx).ok_or(NO_CLAUDE)?,
                "chatgpt" => codex_cli::link(ctx).ok_or(NO_CODEX)?,
                _ => gemini_cli::link(ctx).ok_or(NO_GEMINI)?,
            };
            apply(ctx, id(&n)?, &by).await?;
        }
        Op::Run { mode } => {
            let i = review_of(&mode)?;
            installed()?;
            let (claude, codex, gemini) = commands(ctx);
            let hub = hub()?;
            let _one = CHANGING.lock().await;
            let jobs = jobs(&hub).await.map_err(|e| hub_msg(&e))?;
            let own = ours(ctx, &jobs)?;
            if !any_on(&own) {
                return Err("Enable Retro first.".into());
            }
            let view = script(ctx, &["--view"], None, None).await?;
            // One brand that can run is enough: the script ends the other ones by itself.
            let (claude_on, chatgpt_on, gemini_on) = on(&view);
            if !(claude_on && claude.is_some() || chatgpt_on && codex.is_some() || gemini_on && gemini.is_some()) {
                let none = claude.is_none() && codex.is_none() && gemini.is_none();
                return Err(if none { NO_COMMAND } else if claude_on { NO_CLAUDE } else if chatgpt_on { NO_CODEX } else { NO_GEMINI }.into());
            }
            let last = newest(&view);
            // One job for every review takes the asked one from the queue.
            let one = whole(&own);
            if one && mode == "upkeep" {
                return Err(UPDATES.into());
            }
            let i = if one { 0 } else { i };
            if own[i].is_none() {
                place(ctx, &hub, &REVIEWS[i], None, json!([command(ctx), "--job", mode]), None, None, false).await?;
            }
            script(ctx, &["--queue", &mode], None, None).await?;
            // A review that is off runs this once and stays off.
            hub.call("POST", &format!("{}/run", REVIEWS[i].path()), json!({})).await.map_err(|e| match &e {
                ClientErr::Status(409, kind) if kind == "not-enabled" => OLD_HUB.into(),
                _ => hub_msg(&e),
            })?;
            started(ctx, &last).await;
        }
        Op::Stop => {
            let hub = hub()?;
            let _one = CHANGING.lock().await;
            let jobs = jobs(&hub).await.map_err(|e| hub_msg(&e))?;
            stop_all(&hub, &ours(ctx, &jobs)?).await?;
        }
        Op::Review { mode, on, day, time } => {
            installed()?;
            let hub = hub()?;
            let _one = CHANGING.lock().await;
            change(ctx, &hub, &mode, on, day, time.as_deref()).await?;
        }
        Op::Enable { patch, time } => {
            let hub = hub()?;
            any_command(ctx)?;
            let offs = OFFS.load(Ordering::SeqCst);
            plugin::ensure(ctx, plugin::RETRO).await?;
            let _one = CHANGING.lock().await;
            // Turned off while it downloaded.
            if OFFS.load(Ordering::SeqCst) == offs {
                enable(ctx, &hub, patch, time).await?;
            }
        }
        Op::Disable => {
            let hub = hub()?;
            let _one = CHANGING.lock().await;
            disable(ctx, &hub).await?;
        }
        Op::TakeOver => {
            installed()?;
            let claude = any_command(ctx)?;
            let hub = hub()?;
            let _one = CHANGING.lock().await;
            takeover::run(ctx, &hub, claude.as_deref()).await?;
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// A lydrad with the old single job. `old`: it is from before `monthDays`, and goes down before the DELETE.
    struct Stand {
        jobs: Mutex<Vec<Value>>,
        old: bool,
    }

    impl Hub for Stand {
        async fn call(&self, method: &str, path: &str, mut body: Value) -> Result<Value, ClientErr> {
            let mut jobs = self.jobs.lock().unwrap();
            if self.old {
                if let Some(s) = body["schedule"].as_object_mut() {
                    s.remove("monthDays");
                }
            }
            if (method, path) == ("POST", "/v1/jobs") {
                jobs.push(json!({ "job": body }));
                return Ok(jobs.last().unwrap().clone());
            }
            let mut part = path.trim_start_matches("/v1/jobs/").split('/');
            let name = part.next().unwrap();
            let job = &mut jobs.iter_mut().find(|j| j["job"]["name"] == name).unwrap()["job"];
            match (method, part.next()) {
                ("PUT", _) => body.as_object().unwrap().iter().for_each(|(k, v)| job[k] = v.clone()),
                ("POST", Some("enable")) => job["state"] = json!("enabled"),
                _ => return Err(ClientErr::Down),
            }
            Ok(json!({ "job": job }))
        }
    }

    /// A monthly review without its day runs every day, and spends the plan every day.
    #[test]
    fn an_old_lydrad_never_gets_a_monthly_review_that_runs_every_day() {
        let tmp = tempfile::tempdir().unwrap();
        let ctx = Ctx::test(tmp.path());
        let data = json!({ "jobs": ["daily", "weekly", "monthly", "upkeep"], "config": { "reviews": { "daily": true, "weekly": true, "monthly": true, "upkeep": false } } });
        let one = json!({ "job": { "name": "retro", "state": "enabled", "cmd": [command(&ctx), "--job"], "schedule": { "at": ["09:15"] } } });
        let mut stand = Stand { jobs: Mutex::new(vec![one]), old: true };
        let pass = |stand: &Stand| {
            let jobs = stand.jobs.lock().unwrap().clone();
            let own = ours(&ctx, &jobs).unwrap();
            assert!(whole(&own), "the single job still runs every review");
            tauri::async_runtime::block_on(split(&ctx, stand, &own, &data))
        };

        assert_eq!(pass(&stand), Err(OLD_HUB.into()));
        let monthly = |stand: &Stand| stand.jobs.lock().unwrap().iter().find(|j| j["job"]["name"] == "retro-monthly").unwrap()["job"].clone();
        assert_eq!(monthly(&stand)["state"], "disabled");

        stand.old = false;
        assert_eq!(pass(&stand), Ok(()));
        assert_eq!((&monthly(&stand)["state"], &monthly(&stand)["schedule"]), (&json!("enabled"), &json!({ "at": ["10:57"], "monthDays": [1] })));
        let jobs = stand.jobs.lock().unwrap().clone();
        assert_eq!(jobs.len(), 3, "the checkup stays off");
        assert_eq!(jobs[0]["job"]["cmd"], json!([command(&ctx), "--job", "daily"]));
        assert_eq!(jobs[0]["job"]["schedule"], json!({ "at": ["09:15"] }), "the owner's time stays");
    }
}
