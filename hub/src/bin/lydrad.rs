#[cfg(unix)]
fn main() {
    hub::daemon::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("lydrad runs on macOS and Linux only");
    std::process::exit(1);
}
