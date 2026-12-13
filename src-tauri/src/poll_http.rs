use std::{sync::{Arc, Mutex}, time::Duration};
use reqwest::{redirect::Policy, Url};
use serde::Serialize;
use tauri::{State, WebviewWindow};
use tokio::sync::Notify;
use crate::{shutdown::Shutdown, workspace::{main_window, Result}};

const MAX_REPLY: usize = 2 * 1024 * 1024;

#[derive(Default)]
pub struct PollHttp(Mutex<Option<Request>>);

struct Request {
    id: String,
    cancellation: Arc<Notify>,
    sending: bool,
}

impl PollHttp {
    pub fn is_idle(&self) -> Result<bool> {
        Ok(self.0.lock().map_err(|e| e.to_string())?.is_none())
    }

    pub fn cancel(&self, id: Option<&str>) -> Result<()> {
        let mut active = self.0.lock().map_err(|e| e.to_string())?;
        if let Some(request) = active.as_ref().filter(|request| id.is_none_or(|id| request.id == id)) {
            if request.sending { request.cancellation.notify_one(); }
            else { *active = None; }
        }
        Ok(())
    }
}

struct Finished<'a>(&'a PollHttp);

impl Drop for Finished<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.0.lock() { *active = None; }
    }
}

#[tauri::command]
pub fn background_http_reserve(window: WebviewWindow, state: State<'_, PollHttp>, shutdown: State<'_, Shutdown>, id: String) -> Result<()> {
    main_window(&window)?;
    if id.is_empty() || id.len() > 80 { return Err("Некорректный ID фонового запроса.".into()); }
    let mut active = state.0.lock().map_err(|e| e.to_string())?;
    shutdown.check_running()?;
    if active.is_some() { return Err("Фоновый HTTP-запрос уже выполняется.".into()); }
    *active = Some(Request {id, cancellation: Arc::new(Notify::new()), sending: false});
    Ok(())
}

#[tauri::command]
pub fn background_http_cancel(window: WebviewWindow, state: State<'_, PollHttp>, id: String) -> Result<()> {
    main_window(&window)?;
    state.cancel(Some(&id))
}

#[derive(Serialize)]
pub struct Reply {
    status: u16,
    body: String,
}

#[tauri::command]
pub async fn background_http_send(window: WebviewWindow, state: State<'_, PollHttp>, id: String, url: String, body: String, timeout_ms: u64) -> Result<Reply> {
    main_window(&window)?;
    let cancellation = {
        let mut active = state.0.lock().map_err(|e| e.to_string())?;
        let request = active.as_mut().filter(|request| request.id == id && !request.sending)
            .ok_or("Фоновый запрос отменён или уже отправлен.")?;
        request.sending = true;
        request.cancellation.clone()
    };
    let _finished = Finished(&state);
    let url = Url::parse(&url).map_err(|_| "Некорректный адрес фонового запроса.")?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
    if !(url.scheme() == "https" || loopback && url.scheme() == "http")
        || !url.username().is_empty() || url.password().is_some() || body.len() > 256 * 1024 {
        return Err("Фоновый запрос требует HTTPS и ограниченного JSON-тела.".into());
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(250, 60_000));
    let send = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .redirect(Policy::none())
            .build().map_err(|e| e.without_url().to_string())?;
        let mut response = client.post(url).header("Content-Type", "application/json").body(body)
            .send().await.map_err(|e| e.without_url().to_string())?;
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url().to_string())? {
            if bytes.len() + chunk.len() > MAX_REPLY { return Err("Ответ фонового запроса слишком велик.".into()); }
            bytes.extend_from_slice(&chunk);
        }
        let body = String::from_utf8(bytes).map_err(|_| "Ответ фонового запроса не является UTF-8.")?;
        Ok(Reply {status, body})
    };
    // Both branches drop the response stream before releasing the slot or replying to JS.
    tokio::select! {
        biased;
        _ = cancellation.notified() => Err("Фоновый запрос отменён.".into()),
        result = tokio::time::timeout(timeout, send) => result.map_err(|_| "Фоновый запрос превысил лимит времени.".to_string())?,
    }
}
