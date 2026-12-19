#[cfg(unix)]
fn main() {
    hub::cli::main()
}

#[cfg(not(unix))]
fn main() {
    eprintln!("lydra runs on macOS and Linux only");
    std::process::exit(1);
}
