pub mod claude;
pub mod sync;

pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Lydra");
}
