//! Finds Gemini CLI (`gemini`) and Antigravity CLI (`agy`) commands and checks non-secret sign-in metadata.
//! Never reads `oauth_creds.json` or any token, and never logs command output.
use super::{claude_cli, Ctx};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Gemini CLI model aliases that follow new releases. Any full model name saved by hand still works.
pub const GEMINI_MODELS: [(&str, &str); 4] = [
    ("auto", "Auto"),
    ("pro", "Pro"),
    ("flash", "Flash"),
    ("flash-lite", "Flash Lite"),
];

pub fn find(ctx: &Ctx) -> Option<PathBuf> {
    claude_cli::usual(ctx, "gemini", &[".local/bin", ".npm-global/bin", ".volta/bin"])
}

pub fn find_agy(ctx: &Ctx) -> Option<PathBuf> {
    claude_cli::usual(ctx, "agy", &[".local/bin"])
}

/// Finds `gemini` and keeps `<tools>/gemini` on it.
pub fn link(ctx: &Ctx) -> Option<PathBuf> {
    find(ctx).map(|found| claude_cli::keep(ctx, "gemini", found))
}

/// Finds `agy` and keeps `<tools>/agy` on it.
pub fn link_agy(ctx: &Ctx) -> Option<PathBuf> {
    find_agy(ctx).map(|found| claude_cli::keep(ctx, "agy", found))
}

/// Links both `gemini` and `agy` when present; returns `gemini` else `agy` so Retro works with either.
pub fn link_any(ctx: &Ctx) -> Option<PathBuf> {
    let gemini = link(ctx);
    let agy = link_agy(ctx);
    gemini.or(agy)
}

/// Where Gemini CLI keeps its `.gemini` folder: `$GEMINI_CLI_HOME/.gemini` or `<home>/.gemini`.
pub fn config_dir(home: &Path) -> PathBuf {
    let base = std::env::var_os("GEMINI_CLI_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.to_path_buf());
    base.join(".gemini")
}

/// Reads only the non-secret `active` email field from `google_accounts.json` to tell whether OAuth sign-in is set.
/// Returns `Some(true)` when an active account is recorded, `Some(false)` when explicitly null/empty with no API key
/// auth configured, and `None` when unknown (for example Vertex or ADC). Never reads token files.
pub fn signed_in(ctx: &Ctx) -> Option<bool> {
    let dir = config_dir(&ctx.home);
    if let Ok(bytes) = std::fs::read(dir.join("google_accounts.json")) {
        if let Ok(doc) = serde_json::from_slice::<Value>(&bytes) {
            if doc.get("active").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
                return Some(true);
            }
            if doc.get("active").is_some_and(|v| v.is_null() || v.as_str() == Some("")) {
                let auth = std::fs::read(dir.join("settings.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                    .and_then(|v| v.get("selectedAuthType").and_then(Value::as_str).map(String::from));
                let has_env_key = std::env::var_os("GEMINI_API_KEY").is_some_and(|v| !v.is_empty());
                if !has_env_key && auth.as_deref().is_none_or(|a| a == "oauth-personal") {
                    return Some(false);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn signed_in_reads_active_account_without_touching_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let ctx = Ctx::test(tmp.path());
        let dir = ctx.home.join(".gemini");
        fs::create_dir_all(&dir).unwrap();
        assert_eq!(signed_in(&ctx), None);

        fs::write(dir.join("google_accounts.json"), r#"{"active": "dev@example.com", "old": []}"#).unwrap();
        assert_eq!(signed_in(&ctx), Some(true));

        fs::write(dir.join("google_accounts.json"), r#"{"active": null, "old": []}"#).unwrap();
        let expected = if std::env::var_os("GEMINI_API_KEY").is_some_and(|v| !v.is_empty()) { None } else { Some(false) };
        assert_eq!(signed_in(&ctx), expected);
    }
}
