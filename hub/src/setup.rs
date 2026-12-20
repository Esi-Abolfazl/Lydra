//! Text that connects an agent to the hub: MCP registration commands and AGENTS.md lines.
use std::path::{Path, PathBuf};

/// Where "Install command line tool" links the CLI.
pub fn cli_path(home: &Path) -> PathBuf {
    home.join(".local/bin/lydra")
}

/// Setup for one agent app (`app` is its slug): the MCP command for that app, using its own token.
pub fn agent_setup(cli: &Path, app: &str) -> String {
    let c = cli.display();
    let mcp = match app {
        // The Claude app and the Claude CLI read the same user MCP list: the last one added wins.
        "claude-app" | "claude-cli" => format!(
            "Claude Code:\n  claude mcp add --scope user lydra -- {c} mcp --app {app}\n  \
             The Claude app and the Claude CLI share this entry. The last app you add wins.\n"
        ),
        "codex" => format!("Codex:\n  codex mcp add lydra -- {c} mcp --app {app}\n"),
        "cursor" => format!("Cursor:\n  cursor --add-mcp '{{\"name\":\"lydra\",\"command\":\"{c}\",\"args\":[\"mcp\",\"--app\",\"{app}\"]}}'\n"),
        _ => format!("MCP server command:\n  {c} mcp --app {app}\n"),
    };
    format!(
        "{mcp}\n\
         For an agent's AGENTS.md:\n\
         - Send notifications with `lydra --app {app} --by <your model> notify --source <project>.<what> TITLE MESSAGE`.\n\
         - Add background jobs with `lydra --app {app} job add ...`, and change them with `lydra --app {app} job edit ...`. They wait until the owner approves them in the Lydra window.\n\
         - Make every scheduled or repeating task a Lydra job whenever you can: the owner approves, edits and follows it in one place. Lydra shows launchd and cron tasks read only.\n\
         - Use launchd, cron or a login item only when a Lydra job cannot do the task, for example when it needs root or must run before login. Tell the owner why.\n\
         - When you change a task that runs from launchd or cron, offer to move it into Lydra. Ask the owner before you unload the old one.\n\
         - Never read Lydra's token files.\n"
    )
}
