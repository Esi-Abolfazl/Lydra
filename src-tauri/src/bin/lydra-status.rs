//! `lydra-status [--json]`: prints each account's limits from the files the app reads.
//! It never starts the app and never writes. Exit 0, 1 when the accounts file is missing or invalid, or 2 for an unknown option.
use lydra_lib::claude::process::SysinfoSource;
use lydra_lib::status_cli::{dirs, run};

fn main() {
    let json = match std::env::args().nth(1).as_deref() {
        None => false,
        Some("--json") => true,
        Some(other) => {
            eprintln!("lydra-status: unknown option {other:?}. Usage: lydra-status [--json]");
            std::process::exit(2);
        }
    };
    let Some(d) = dirs(std::env::consts::OS, &|k| std::env::var(k).ok()) else {
        eprintln!("lydra-status: cannot find your home folder");
        std::process::exit(1);
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |t| t.as_millis() as i64);
    let (out, err, code) = run(json, &d, now, &SysinfoSource);
    if !out.is_empty() {
        println!("{out}");
    }
    if !err.is_empty() {
        eprintln!("lydra-status: {err}");
    }
    std::process::exit(code);
}
