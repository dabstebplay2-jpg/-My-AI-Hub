//! Provisioned by a future isolated host, never by model input or the desktop profile.
use std::{sync::{Arc, Mutex}, time::Duration};
use reqwest::{redirect::Policy, Client, Method, RequestBuilder};
use serde::Serialize;
use tauri::{ipc::Channel, Manager, WebviewWindow};
use tokio::sync::Notify;

use crate::{real_model_files::RealModelFiles, workspace::{main_window, Result}};

const MAX_BODY: usize = 1024 * 1024;
const MAX_RESPONSE: usize = 2 * 1024 * 1024;

pub struct RealModelScope {
    files: RealModelFiles,
    transport: ModelTransport,
    active: Mutex<Option<ActiveRequest>>,
}

impl RealModelScope {
    pub fn new(files: RealModelFiles, endpoint: &str, model: String, prompt: String) -> Result<Self> {
        Ok(Self { files, transport: ModelTransport::new(endpoint, model, prompt)?, active: Mutex::new(None) })
    }
}

struct ModelTransport {
    origin: String,
    route: &'static str,
    model: String,
    prompt: String,
    client: Client,
}

impl ModelTransport {
    fn new(endpoint: &str, model: String, prompt: String) -> Result<Self> {
        let address = endpoint.strip_prefix("http://").ok_or("Use an explicit HTTP loopback endpoint")?;
        let (authority, route) = address.split_once('/').ok_or("Model endpoint requires an API route")?;
        let (host, port) = authority.split_once(':').ok_or("Model endpoint requires an explicit port")?;
        if !matches!(host, "127.0.0.1" | "localhost") || !port.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("Use a numerical loopback IP or localhost".into());
        }
        let port = port.parse::<u16>().ok().filter(|port| *port > 0).ok_or("Invalid model port")?;
        let route = match route {
            "api/chat" => "/api/chat",
            "v1/chat/completions" => "/v1/chat/completions",
            _ => return Err("Unsupported model API route".into()),
        };
        if model.trim().is_empty() || model.len() > 512 || model.chars().any(char::is_control) {
            return Err("Model scope requires an explicit model ID".into());
        }
        if prompt.trim().is_empty() || prompt.len() > 16 * 1024 || prompt.contains('\0') {
            return Err("Model scope requires a bounded synthetic prompt".into());
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .read_timeout(Duration::from_secs(45))
            .timeout(Duration::from_secs(120))
            .build().map_err(|error| error.without_url().to_string())?;
        let origin = if port == 80 { "http://127.0.0.1".into() } else { format!("http://127.0.0.1:{port}") };
        Ok(Self { origin, route, model, prompt, client })
    }

    fn endpoint(&self) -> String { format!("{}{}", self.origin, self.route) }

    fn request(&self, url: &str, method: &str, body: Option<String>) -> Result<RequestBuilder> {
        let route = url.strip_prefix(&self.origin).ok_or("HTTP target is outside the model scope")?;
        let mut request = match (self.route, route, method, body.as_deref()) {
            ("/api/chat", "/api/tags" | "/api/ps", "GET", None)
            | ("/v1/chat/completions", "/v1/models", "GET", None) => self.client.get(url),
            (_, path, "POST", Some(text)) if text.len() <= MAX_BODY
                && (path == self.route || self.route == "/api/chat" && path == "/api/show") => {
                let json: serde_json::Value = serde_json::from_str(text).map_err(|_| "Only JSON requests are allowed")?;
                if json.get("model").and_then(serde_json::Value::as_str) != Some(&self.model) {
                    return Err("Requested model is outside the model scope".into());
                }
                if path == self.route {
                    if json.get("stream").and_then(serde_json::Value::as_bool) != Some(true) {
                        return Err("Only explicit streamed model turns are allowed".into());
                    }
                    let fixture_prompt = json.get("messages").and_then(serde_json::Value::as_array)
                        .is_some_and(|messages| messages.iter().any(|message| {
                            message.get("role").and_then(serde_json::Value::as_str) == Some("user")
                                && message.get("content").and_then(serde_json::Value::as_str) == Some(&self.prompt)
                        }));
                    if !fixture_prompt { return Err("Model turn is missing its synthetic fixture prompt".into()); }
                }
                self.client.request(Method::POST, url).header("Content-Type", "application/json")
            }
            _ => return Err("HTTP method or route is outside the model scope".into()),
        };
        if let Some(body) = body { request = request.body(body); }
        Ok(request)
    }
}

struct ActiveRequest {
    id: String,
    started: bool,
    cancel: Arc<Notify>,
}

struct FinishRequest<'a>(&'a RealModelScope);
impl Drop for FinishRequest<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() { *active = None; }
    }
}

#[derive(Serialize)]
pub struct ScopeInfo { endpoint: String, model: String, prompt: String, create: bool }

#[tauri::command]
pub fn real_model_scope_info(window: WebviewWindow) -> Result<ScopeInfo> {
    main_window(&window)?;
    let scope = window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?;
    Ok(ScopeInfo {
        endpoint: scope.transport.endpoint(), model: scope.transport.model.clone(),
        prompt: scope.transport.prompt.clone(), create: scope.files.may_create()?,
    })
}

#[tauri::command]
pub fn real_model_list(window: WebviewWindow, path: String) -> Result<Vec<String>> {
    main_window(&window)?;
    window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?.files.list(&path)
}

#[tauri::command]
pub fn real_model_read(window: WebviewWindow, path: String) -> Result<String> {
    main_window(&window)?;
    window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?.files.read(&path)
}

#[tauri::command]
pub fn real_model_create(window: WebviewWindow, path: String, content: String) -> Result<usize> {
    main_window(&window)?;
    window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?.files.create(&path, &content)
}

#[tauri::command]
pub fn real_model_http_reserve(window: WebviewWindow, id: String) -> Result<()> {
    main_window(&window)?;
    let scope = window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?;
    let mut active = scope.active.lock().map_err(|error| error.to_string())?;
    if active.is_some() || id.is_empty() || id.len() > 80 { return Err("Model HTTP slot is unavailable".into()); }
    *active = Some(ActiveRequest { id, started: false, cancel: Arc::new(Notify::new()) });
    Ok(())
}

#[tauri::command]
pub fn real_model_http_cancel(window: WebviewWindow, id: String) -> Result<()> {
    main_window(&window)?;
    let scope = window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?;
    let mut active = scope.active.lock().map_err(|error| error.to_string())?;
    if let Some(request) = active.as_ref().filter(|request| request.id == id) {
        if request.started { request.cancel.notify_one(); }
        else { *active = None; }
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum HttpFrame {
    Head { status: u16, content_type: Option<String> },
    Chunk { bytes: Vec<u8> },
    End,
}

async fn stream(request: RequestBuilder, notify: impl Fn(HttpFrame) -> Result<()>) -> Result<()> {
    let mut response = request.send().await.map_err(|error| error.without_url().to_string())?;
    if response.status().is_redirection() { return Err("Model HTTP redirects are forbidden".into()); }
    let status = response.status().as_u16();
    let content_type = response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok()).map(str::to_owned);
    notify(HttpFrame::Head { status, content_type })?;
    let mut size = 0;
    while let Some(bytes) = response.chunk().await.map_err(|error| error.without_url().to_string())? {
        size += bytes.len();
        if size > MAX_RESPONSE { return Err("Model response exceeds the fixture limit".into()); }
        for chunk in bytes.chunks(16 * 1024) { notify(HttpFrame::Chunk { bytes: chunk.to_vec() })?; }
    }
    notify(HttpFrame::End)
}

#[tauri::command]
pub async fn real_model_http_send(
    window: WebviewWindow, id: String, url: String, method: String, body: Option<String>, frames: Channel<HttpFrame>,
) -> Result<()> {
    main_window(&window)?;
    let scope = window.try_state::<RealModelScope>().ok_or("BLOCKED: no isolated fixture scope")?;
    let cancel = {
        let mut active = scope.active.lock().map_err(|error| error.to_string())?;
        let request = active.as_mut().filter(|request| request.id == id && !request.started)
            .ok_or("Model HTTP request was not reserved")?;
        request.started = true;
        request.cancel.clone()
    };
    let _finished = FinishRequest(&scope);
    let request = scope.transport.request(&url, &method, body)?;
    tokio::select! {
        biased;
        _ = cancel.notified() => Err("Model HTTP request cancelled".into()),
        result = stream(request, |frame| frames.send(frame).map_err(|error| error.to_string())) => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read, Write}, net::TcpListener, sync::mpsc, thread};

    #[test]
    fn model_scope_denies_external_targets_other_ports_paths_and_models() {
        for endpoint in [
            "https://127.0.0.1:8000/api/chat", "http://127.1:8000/api/chat",
            "http://user@localhost:8000/api/chat", "http://example.test:8000/api/chat",
            "http://127.0.0.1:8000/api/chat?parameter=1", "http://localhost/api/chat",
        ] {
            assert!(ModelTransport::new(endpoint, "fixture".into(), "fixture question".into()).is_err());
        }
        let scope = ModelTransport::new("http://localhost:8000/api/chat", "fixture".into(), "fixture question".into()).unwrap();
        assert_eq!(scope.endpoint(), "http://127.0.0.1:8000/api/chat");
        for url in [
            "http://example.test:8000/api/chat", "http://127.0.0.1:8001/api/chat",
            "http://127.0.0.1:8000@example.test/api/chat", "http://127.0.0.1:8000/pull",
            "http://127.0.0.1:8000/api/tags?x=1",
        ] {
            assert!(scope.request(url, "GET", None).is_err());
        }
        assert!(scope.request(&scope.endpoint(), "POST", Some(r#"{"model":"other","stream":true,"messages":[{}]}"#.into())).is_err());
        assert!(scope.request(&scope.endpoint(), "POST", Some(r#"{"model":"fixture","stream":false,"messages":[]}"#.into())).is_err());
        assert!(scope.request(&scope.endpoint(), "POST", Some(r#"{"model":"fixture","stream":true,"messages":[]}"#.into())).is_err());
        assert!(scope.request(&scope.endpoint(), "POST", Some(r#"{"model":"fixture","stream":true,"messages":[{"role":"user","content":"other prompt"}]}"#.into())).is_err());
        assert!(scope.request(&scope.endpoint(), "POST", Some(r#"{"model":"fixture","stream":true,"messages":[{"role":"user","content":"fixture question"}]}"#.into())).is_ok());
    }

    #[tokio::test]
    async fn local_http_stream_returns_data_and_cannot_follow_redirect() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let other = TcpListener::bind("127.0.0.1:0").unwrap();
        let redirect = other.local_addr().unwrap();
        let (send, receive) = mpsc::channel();
        let server = thread::spawn(move || {
            for response in [
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_owned(),
                format!("HTTP/1.1 302 Found\r\nLocation: http://{redirect}/outside\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
            ] {
                let (mut client, _) = listener.accept().unwrap();
                client.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut bytes = Vec::new();
                while !bytes.ends_with(b"\r\n\r\n") && bytes.len() < 4096 {
                    let mut byte = [0];
                    client.read_exact(&mut byte).unwrap();
                    bytes.push(byte[0]);
                }
                send.send(String::from_utf8(bytes).unwrap()).unwrap();
                client.write_all(response.as_bytes()).unwrap();
            }
        });
        let scope = ModelTransport::new(&format!("http://localhost:{port}/api/chat"), "fixture".into(), "fixture question".into()).unwrap();
        let url = format!("{}/api/tags", scope.origin);
        let received = Mutex::new(Vec::new());
        stream(scope.request(&url, "GET", None).unwrap(), |frame| {
            received.lock().unwrap().push(frame);
            Ok(())
        }).await.unwrap();
        assert!(matches!(&received.lock().unwrap()[0], HttpFrame::Head {status:200,..}));
        assert!(matches!(&received.lock().unwrap()[1], HttpFrame::Chunk {bytes} if bytes == b"ok"));
        let error = stream(scope.request(&url, "GET", None).unwrap(), |_| Ok(())).await.unwrap_err();
        assert!(error.contains("redirects"));
        server.join().unwrap();
        for _ in 0..2 {
            let request = receive.recv().unwrap().to_ascii_lowercase();
            assert!(request.starts_with("get /api/tags "));
            assert!(!request.contains("authorization:"));
        }
        other.set_nonblocking(true).unwrap();
        assert_eq!(other.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
    }
}
