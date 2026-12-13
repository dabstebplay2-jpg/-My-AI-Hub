use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    // The launcher checks this marker before starting an EXE, including older releases.
    if std::env::args_os().nth(1).is_some_and(|argument| argument == std::hint::black_box("--activate-only")) {
        let activated = single_instance::activate_existing(&context.config().identifier);
        std::process::exit(if activated { 0 } else { 3 });
    }
    #[cfg(windows)]
    let _instance = match single_instance::acquire(&context.config().identifier) {
        Ok(Some(instance)) => instance,
        Ok(None) => return,
        Err(error) => panic!("Could not enforce single instance: {error}"),
    };

    // Start in the useful scoped mode: sandbox commands run automatically,
    // while arbitrary host commands still require explicit approval.
    let mut coding_runtime = CodingRuntime::default();
    coding_runtime.access.get_mut().expect("coding access state").mode = access::AccessMode::Auto;
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.on_window_event(background::on_window_event);

    builder
        .manage(coding_runtime)
        .manage(shutdown::Shutdown::default())
        .manage(poll_http::PollHttp::default())
        .setup(|app| {
            let mode=access::initial_access_mode(app.handle());
            if let Ok(mut state)=app.state::<CodingRuntime>().access.lock() { state.mode=mode; }
            #[cfg(windows)]
            background::setup(app)?;
            Ok(())
        })
        .manage(public_web::WebRuntime::default())
        .invoke_handler(tauri::generate_handler![workspace::code_list, workspace::code_read, workspace::code_search,
            workspace::code_rules, workspace::code_apply, workspace::code_restore, workspace::code_checkpoints,
            processes::code_run, processes::code_cancel, processes::code_git,
            access::code_access_status, access::code_set_access, access::code_prepare_command, access::code_approve_command,
            python_tool::code_prepare_python,
            credentials::credential_read, credentials::credential_write,
            files::chat_prepare_file, files::chat_write_file,
            public_web::web_fetch_public, public_web::web_cancel,
            shutdown::runtime_exit_pending, shutdown::runtime_drain, shutdown::runtime_exit_finished,
            poll_http::background_http_reserve, poll_http::background_http_send, poll_http::background_http_cancel,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_scope_info,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_list,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_read,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_create,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_http_reserve,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_http_send,
            #[cfg(all(windows, debug_assertions))] real_model_scope::real_model_http_cancel])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .run(context)
        .expect("Failed to start AI Hub");
}
mod workspace;
mod processes;
mod python_tool;
mod credentials;
mod access;
mod files;
mod public_web;
mod shutdown;
mod poll_http;
#[cfg(windows)]
pub mod real_model_files;
#[cfg(windows)]
pub mod real_model_scope;
#[cfg(windows)]
mod background;
#[cfg(windows)]
mod windows_lifecycle;
#[cfg(windows)]
mod single_instance;
use std::{collections::{HashMap, HashSet}, sync::{Arc, Mutex, atomic::AtomicBool}};

#[derive(Default)]
pub struct CodingRuntime {
    access: Mutex<access::AccessRuntime>,
    edits: Mutex<()>,
    jobs: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    cancelled: Mutex<HashSet<String>>,
    sandboxes: Arc<Mutex<HashSet<String>>>,
}
