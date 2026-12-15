use std::{sync::Mutex, time::Duration};
#[cfg(windows)]
use std::sync::atomic::Ordering;
#[cfg(windows)]
use tauri::Emitter;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use crate::{CodingRuntime, public_web::WebRuntime, workspace::{main_window, Result}};

#[derive(Default)]
pub struct Shutdown(Mutex<Lifecycle>);

#[derive(Default)]
struct Lifecycle {
    #[cfg(windows)]
    next_id: u32,
    pending: Option<ExitAttempt>,
}

struct ExitAttempt {
    id: u32,
    result: Option<Result<()>>,
}

impl Shutdown {
    fn pending(&self) -> Result<Option<u32>> {
        Ok(self.0.lock().map_err(|error| error.to_string())?.pending.as_ref().map(|attempt| attempt.id))
    }

    pub fn check_running(&self) -> Result<()> {
        if self.pending()?.is_some() {
            return Err("Приложение завершает работу.".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
#[tauri::command]
pub fn runtime_request_exit(window: WebviewWindow, app: AppHandle) -> Result<()> {
    main_window(&window)?;
    request_exit(&app);
    Ok(())
}

#[cfg(windows)]
pub fn request_exit(app: &AppHandle) {
    let shutdown = app.state::<Shutdown>();
    let id = {
        let Ok(mut lifecycle) = shutdown.0.lock() else { return };
        if lifecycle.pending.is_some() { return; }
        lifecycle.next_id = lifecycle.next_id.wrapping_add(1);
        let id = lifecycle.next_id;
        lifecycle.pending = Some(ExitAttempt {id, result: None});
        id
    };

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = finish_exit(&app, id).await;
        match result {
            Ok(()) => {
                // Retry only after the renderer has flushed its workspace. An unavailable
                // Docker daemon must not veto an otherwise successful shutdown.
                let sandboxes = app.state::<CodingRuntime>().sandboxes.clone();
                match tauri::async_runtime::spawn_blocking(move || crate::processes::cleanup_sandboxes(&sandboxes)).await {
                    Ok(Ok(())) => {}
                    Ok(Err(error)) => eprintln!("Sandbox cleanup failed: {error}"),
                    Err(error) => eprintln!("Sandbox cleanup task failed: {error}"),
                }
                app.exit(0)
            }
            Err(error) => {
                if let Ok(mut lifecycle) = app.state::<Shutdown>().0.lock() {
                    lifecycle.pending = None;
                }
                eprintln!("Graceful exit blocked: {error}");
                let _ = app.emit_to("main", "runtime-exit-failed", error);
                let foreground = app.clone();
                let _ = app.run_on_main_thread(move || crate::background::show_main(&foreground));
            }
        }
    });
}

#[cfg(windows)]
async fn finish_exit(app: &AppHandle, id: u32) -> Result<()> {
    // Admission checks are made while holding each job map lock. Once pending
    // is set, anything admitted earlier is seen and cancelled here.
    for cancel in app.state::<CodingRuntime>().jobs.lock().map_err(|e| e.to_string())?.values() {
        cancel.store(true, Ordering::Relaxed);
    }
    app.state::<WebRuntime>().cancel_all()?;
    app.emit_to("main", "runtime-exit-requested", id).map_err(|e| e.to_string())?;
    let wait = async {
        loop {
            let result = app.state::<Shutdown>().0.lock().map_err(|e| e.to_string())?
                .pending.as_mut().and_then(|attempt| attempt.result.take());
            if let Some(result) = result { return result; }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(30), wait).await
        .map_err(|_| "Не удалось завершить задачи и сохранить данные за 30 секунд. Повторите выход.".to_string())?
}

#[tauri::command]
pub fn runtime_exit_pending(window: WebviewWindow, shutdown: State<'_, Shutdown>) -> Result<Option<u32>> {
    main_window(&window)?;
    shutdown.pending()
}

#[tauri::command]
pub async fn runtime_drain(window: WebviewWindow, app: AppHandle, shutdown: State<'_, Shutdown>, id: u32) -> Result<()> {
    main_window(&window)?;
    if shutdown.pending()? != Some(id) { return Err("Попытка выхода уже завершена.".into()); }
    let coding = app.state::<CodingRuntime>();
    let web = app.state::<WebRuntime>();
    let wait = async {
        loop {
            if coding.jobs.lock().map_err(|e| e.to_string())?.is_empty() && web.is_idle()? { return Ok::<(), String>(()); }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(12), wait).await
        .map_err(|_| "Задачи ещё завершаются. Повторите выход.".to_string())?
}

#[tauri::command]
pub fn runtime_exit_finished(window: WebviewWindow, shutdown: State<'_, Shutdown>, id: u32, error: Option<String>) -> Result<()> {
    main_window(&window)?;
    let mut lifecycle = shutdown.0.lock().map_err(|error| error.to_string())?;
    if let Some(attempt) = lifecycle.pending.as_mut().filter(|attempt| attempt.id == id) {
        attempt.result = Some(error.map_or(Ok(()), Err));
    }
    Ok(())
}
