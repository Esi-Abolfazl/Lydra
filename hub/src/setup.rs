//! Text that connects an agent to the hub: MCP registration commands and AGENTS.md lines.
use std::path::{Path, PathBuf};

/// What an agent would use in place of a Lydra job on this system.
pub const OTHER_WAYS: &str = if cfg!(target_os = "macos") {
    "launchd, cron or a login item"
} else if cfg!(windows) {
    "Task Scheduler or a startup program"
} else {
    "a systemd timer, cron or an autostart entry"
};
/// The window lists launchd jobs on macOS only.
pub const SHOWN: &str = if cfg!(target_os = "macos") { " Lydra shows launchd and cron tasks read only." } else { "" };

/// How an agent sets Lydra up for the user. `--help`, the MCP instructions and `agent_setup` say the same.
pub const SET_UP: &str = "To set up Lydra (its app settings, sync groups and channels) or Retro for the user, call `setup show` first, ask the user about each choice that costs or shares something (whether Claude, ChatGPT and Gemini each review their own sessions, with which model, calls in a daily review, folders, which accounts share a sync group, whether a group shares its saved environments), send ONE request with `setup ask`, tell the user to open Needs You in Lydra and approve it, and pass on the `steps`. Never edit Lydra's files. Never ask the user for a token or password.";

/// Where "Install command line tool" links the CLI. Windows gets a copy.
pub fn cli_path(home: &Path) -> PathBuf {
    if cfg!(windows) {
        home.join(r".lydra\bin\lydra.exe")
    } else {
        home.join(".local/bin/lydra")
    }
}

/// Setup for one agent app (`app` is its slug): the MCP command for that app, using its own token.
pub fn agent_setup(cli: &Path, app: &str) -> String {
    let path = cli.display().to_string();
    let c = if path.contains(' ') { format!("\"{path}\"") } else { path.clone() };
    let mcp = match app {
        // The Claude app and the Claude CLI read the same user MCP list: the last one added wins.
        "claude-app" | "claude-cli" => format!(
            "Claude Code:\n  claude mcp add --scope user lydra -- {c} mcp --app {app}\n  \
             The Claude app and the Claude CLI share this entry. The last app you add wins.\n"
        ),
        "codex" => format!("Codex:\n  codex mcp add lydra -- {c} mcp --app {app}\n"),
        "antigravity" | "agy" => format!("Antigravity:\n  agy mcp add lydra -- {c} mcp --app {app}\n"),
        "gemini-cli" | "gemini" => format!("Gemini CLI:\n  gemini mcp add --scope user lydra {c} mcp --app {app}\n"),
        // PowerShell and cmd quote differently, and neither passes JSON through unchanged.
        "cursor" if cfg!(windows) => format!(
            "Cursor, in %USERPROFILE%\\.cursor\\mcp.json:\n  {{\"mcpServers\":{{\"lydra\":{{\"command\":{},\"args\":[\"mcp\",\"--app\",\"{app}\"]}}}}}}\n",
            serde_json::json!(path)
        ),
        "cursor" => format!("Cursor:\n  cursor --add-mcp '{{\"name\":\"lydra\",\"command\":\"{path}\",\"args\":[\"mcp\",\"--app\",\"{app}\"]}}'\n"),
        _ => format!("MCP server command:\n  {c} mcp --app {app}\n"),
    };
    format!(
        "{mcp}\n\
         For an agent's AGENTS.md:\n\
         - Send notifications with `lydra --app {app} --by <your model> notify --source <project>.<what> TITLE MESSAGE`.\n\
         - Add background jobs with `lydra --app {app} job add ...`, and change them with `lydra --app {app} job edit ...`. They wait until the owner approves them in the Lydra window.\n\
         - Make every scheduled or repeating task a Lydra job whenever you can: the owner approves, edits and follows it in one place.{SHOWN}\n\
         - Use {OTHER_WAYS} only when a Lydra job cannot do the task, for example when it needs root or must run before login. Tell the owner why.\n\
         - When you change a task that runs that way, offer to move it into Lydra. Ask the owner before you unload the old one.\n\
         - {SET_UP} The command is `lydra --app {app} setup ...`.\n\
         - Never read Lydra's token files.\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gemini_cli_setup_uses_gemini_mcp_add() {
        let out = agent_setup(Path::new("/usr/local/bin/lydra"), "gemini-cli");
        assert!(out.contains("gemini mcp add --scope user lydra /usr/local/bin/lydra mcp --app gemini-cli"), "{out}");
        assert!(out.contains("lydra --app gemini-cli"));
    }

    #[test]
    fn antigravity_setup_uses_agy_mcp_add() {
        let out = agent_setup(Path::new("/usr/local/bin/lydra"), "antigravity");
        assert!(out.contains("agy mcp add lydra -- /usr/local/bin/lydra mcp --app antigravity"), "{out}");
        assert!(out.contains("lydra --app antigravity"));
    }
}
