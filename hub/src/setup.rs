//! Text that connects an agent to the hub: MCP registration commands and AGENTS.md lines.
use std::path::{Path, PathBuf};

/// Where "Install command line tool" links the CLI.
pub fn cli_path(home: &Path) -> PathBuf {
    home.join(".local/bin/lydra")
}

pub fn agent_setup(cli: &Path) -> String {
    let c = cli.display();
    format!(
        "Claude Code:\n  claude mcp add --scope user lydra -- {c} mcp\n\n\
         Codex:\n  codex mcp add lydra -- {c} mcp\n\n\
         Cursor:\n  cursor --add-mcp '{{\"name\":\"lydra\",\"command\":\"{c}\",\"args\":[\"mcp\"]}}'\n\n\
         For an agent's AGENTS.md:\n\
         - Send notifications with `lydra notify --source <project>.<what> TITLE MESSAGE`.\n\
         - Add background jobs with `lydra job add ...`. They stay pending until the owner approves them in the Lydra window.\n\
         - Never read Lydra's token files.\n"
    )
}
