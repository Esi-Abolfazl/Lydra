//! The bundle's `lydra-cli`: the CLI lives in the `hub` crate; this only gives it a name in the app.
#[cfg(unix)]
fn main() {
    hub::cli::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("lydra runs on macOS and Linux only");
    std::process::exit(1);
}
