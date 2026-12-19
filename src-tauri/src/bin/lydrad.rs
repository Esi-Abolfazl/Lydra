//! The bundle's `lydrad`: the daemon lives in the `hub` crate; this only gives it a name in the app.
#[cfg(unix)]
fn main() {
    hub::daemon::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("lydrad runs on macOS and Linux only");
    std::process::exit(1);
}
