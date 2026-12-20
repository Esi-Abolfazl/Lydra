//! `lydra mcp`: an MCP server on stdio. Every tool calls the same `client` helpers as the CLI.
//! Nothing but JSON-RPC goes to stdout. A failed call is a tool result with `is_error`.
use crate::client::{self, ClientErr};
use crate::store::Store;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::{tool, tool_handler, tool_router, ServiceExt};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone)]
pub struct Lydra {
    store: Store,
    /// This machine's token, from `lydra mcp --app` or the CLI's order.
    who: client::Who,
}

#[derive(Deserialize, JsonSchema)]
struct NotifyP {
    /// Who sends it, like `project.what`. Lowercase letters, digits, `.`, `_`, `-`. Default `mcp`.
    source: Option<String>,
    title: String,
    #[serde(default)]
    message: String,
    /// Absolute path. The owner can reveal it in Finder from the notification's details.
    open_path: Option<String>,
    /// The longer text the owner sees when they open the notification in Lydra. At most 20000 characters.
    details: Option<String>,
    /// error, success, warning or info. Default info.
    level: Option<String>,
    /// Saved host name. Default: this machine.
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct JobAddP {
    /// a-z, 0-9 and -, at most 40 characters.
    name: String,
    /// Interval like `30m`, `4h` or `1d` (at least 1m). Use this or `at`.
    every: Option<String>,
    /// Times of day like `06:00`, in the host's time zone. Use this or `every`.
    at: Option<Vec<String>>,
    /// ISO weekdays for `at`, 1 is Monday.
    weekdays: Option<Vec<u8>>,
    /// Program and arguments. The program must be an absolute path.
    cmd: Vec<String>,
    cwd: Option<String>,
    env: Option<BTreeMap<String, String>>,
    timeout_secs: Option<u64>,
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct JobEditP {
    name: String,
    /// New interval like `30m`. Replaces the schedule; use this or `at`.
    every: Option<String>,
    /// New times of day like `06:00`. Replaces the schedule; use this or `every`.
    at: Option<Vec<String>>,
    weekdays: Option<Vec<u8>>,
    /// New program and arguments. The program must be an absolute path.
    cmd: Option<Vec<String>>,
    /// New working folder; an empty string clears it.
    cwd: Option<String>,
    /// Variables to set or replace. Values of existing ones are never shown to agents.
    env: Option<BTreeMap<String, String>>,
    /// Variable names to remove.
    env_remove: Option<Vec<String>>,
    timeout_secs: Option<u64>,
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct HostP {
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct JobP {
    name: String,
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct LogP {
    name: String,
    /// Last N lines. Default 200, at most 2000.
    tail: Option<usize>,
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct HistoryP {
    /// Default 20, at most 200.
    limit: Option<usize>,
    host: Option<String>,
    /// The model you run as, like `Opus 5.5`. The owner sees it as a claim.
    by: Option<String>,
}

fn text(v: Value, err: bool) -> CallToolResult {
    let t = serde_json::to_string_pretty(&v).unwrap_or_default();
    let c = vec![ContentBlock::text(t)];
    if err { CallToolResult::error(c) } else { CallToolResult::success(c) }
}

fn reply(r: Result<Value, ClientErr>) -> CallToolResult {
    match r {
        Ok(v) => text(v, false),
        Err(e) => text(Value::String(e.to_string()), true),
    }
}

impl Lydra {
    // The error is the tool result itself, returned as is by every tool.
    #[allow(clippy::result_large_err)]
    fn client(&self, host: &Option<String>, by: Option<String>, rc: &RequestContext<RoleServer>) -> Result<client::Client, CallToolResult> {
        let mut ctx = client::Context::from_env(by);
        ctx.client = rc.peer.peer_info().map(|i| format!("{} {}", i.client_info.name, i.client_info.version));
        client::resolve(&self.store, host.as_deref(), &self.who, &ctx).map_err(|e| text(Value::String(e), true))
    }
}

#[tool_router]
impl Lydra {
    #[tool(description = "Send a notification through Lydra. It goes to the channels the owner set up.")]
    async fn notify(&self, Parameters(p): Parameters<NotifyP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        reply(c.notify(p.source.as_deref().unwrap_or("mcp"), &p.title, &p.message, p.open_path.as_deref(), p.details.as_deref(), p.level.as_deref()).await)
    }

    #[tool(description = "Add a background job. Prefer this to launchd, cron or a login item for any scheduled or repeating task. It stays pending until the owner approves it in the Lydra window.")]
    async fn job_add(&self, Parameters(p): Parameters<JobAddP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        let spec = client::JobSpec {
            name: p.name,
            every: p.every,
            at: p.at.unwrap_or_default(),
            weekdays: p.weekdays.unwrap_or_default(),
            cmd: p.cmd,
            cwd: p.cwd,
            env: p.env.unwrap_or_default(),
            timeout_secs: p.timeout_secs,
        };
        reply(c.job_add(&spec).await)
    }

    #[tool(description = "Change a background job. Give only the fields to change. On an approved job the change waits for the owner's approval and the approved version keeps running.")]
    async fn job_edit(&self, Parameters(p): Parameters<JobEditP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        let patch = client::JobPatch {
            every: p.every,
            at: p.at.unwrap_or_default(),
            weekdays: p.weekdays.unwrap_or_default(),
            cmd: p.cmd.unwrap_or_default(),
            cwd: p.cwd,
            env: p.env.unwrap_or_default(),
            env_remove: p.env_remove.unwrap_or_default(),
            timeout_secs: p.timeout_secs,
        };
        reply(c.job_edit(&p.name, &patch).await.map(|mut v| {
            v["note"] = Value::String(crate::cli::edit_note(&v).into());
            v
        }))
    }

    #[tool(description = "List the background jobs with their state and last run.")]
    async fn job_list(&self, Parameters(p): Parameters<HostP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        reply(c.job_list().await)
    }

    #[tool(description = "Run an approved job now.")]
    async fn job_run(&self, Parameters(p): Parameters<JobP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        reply(c.job_run(&p.name).await)
    }

    #[tool(description = "Stop a running job.")]
    async fn job_stop(&self, Parameters(p): Parameters<JobP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        reply(c.job_stop(&p.name).await)
    }

    #[tool(description = "Read the last lines of a job's output.")]
    async fn job_log(&self, Parameters(p): Parameters<LogP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        reply(c.job_log(&p.name, p.tail).await)
    }

    #[tool(description = "Read the most recent notifications.")]
    async fn history_recent(&self, Parameters(p): Parameters<HistoryP>, rc: RequestContext<RoleServer>) -> CallToolResult {
        let c = match self.client(&p.host, p.by.clone(), &rc) { Ok(c) => c, Err(r) => return r };
        let n = p.limit.unwrap_or(20).clamp(1, 200);
        reply(c.history_after(None).await.map(|v| match v {
            Value::Array(a) => Value::Array(a[a.len().saturating_sub(n)..].to_vec()),
            other => other,
        }))
    }
}

#[tool_handler]
impl rmcp::ServerHandler for Lydra {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("lydra", crate::VERSION))
            .with_instructions(
                "Lydra hub: send notifications and add or change background jobs. Every notification passes `details`: what happened, the cause if you know it, and the next step for the owner; keep `message` to one line, and pass `level` (error when something failed, success when a task finished). A job script you write calls `lydra notify --details` on a failure it understands, with the reason in plain words; lydrad itself adds the command and the end of the output to every failed run. Jobs you add, and changes to approved jobs, wait until the owner approves them. Pass `by` with the model you run as. Make every scheduled or repeating task a Lydra job whenever you can, so the owner approves and follows it in one place; Lydra shows launchd and cron tasks read only. Use launchd, cron or a login item only when a job cannot do the task (it needs root or must run before login), and tell the owner why. When you change a launchd or cron task, offer to move it here, and ask before you unload the old one.",
            )
    }
}

pub async fn run(store: Store, who: client::Who) -> Result<(), String> {
    let server = Lydra { store, who }
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|_| "mcp: could not start".to_string())?;
    server.waiting().await.map_err(|_| "mcp: stopped with an error".to_string())?;
    Ok(())
}
