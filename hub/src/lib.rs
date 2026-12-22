//! Lydra hub core: store, history, routes, channels, secrets, jobs and the daemon. No Tauri dependency.
/// The one version of lydrad. The window compares its running daemon against this.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub mod auth;
pub mod channels;
pub mod config;
pub mod history;
pub mod jobs;
pub mod log;
pub mod routes;
pub mod secrets;
pub mod setup;
pub mod store;
pub mod tls;

// Unix sockets, process groups and signals: lydrad runs on macOS and Linux only.
#[cfg(unix)]
pub mod api;
#[cfg(unix)]
pub mod channels_api;
#[cfg(unix)]
pub mod core;
#[cfg(unix)]
pub mod daemon;
#[cfg(unix)]
pub mod relay;
#[cfg(unix)]
pub mod runner;
#[cfg(unix)]
pub mod scheduler;
#[cfg(unix)]
pub mod cli;
#[cfg(unix)]
pub mod client;
#[cfg(unix)]
pub mod hosts;
#[cfg(unix)]
pub mod mcp;
