fn main() {
    // Windows embeds the ICO in the executable. Track it explicitly so a
    // branding-only change also rebuilds the native resource (not just NSIS).
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
