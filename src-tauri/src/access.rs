use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, time::{Duration, Instant}};
use tauri::{Manager, State, WebviewWindow};
use crate::{CodingRuntime, workspace::{Result, main_window, root_path, unique_id}};
pub const IMAGE: &str = "mcr.microsoft.com/dotnet/sdk:8.0";
#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all="snake_case")]
pub enum AccessMode { #[default] AlwaysAsk, Auto, Full }
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all="snake_case")]
pub enum Shell { Powershell, Cmd, Python }
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all="snake_case")]
pub enum Scope { Sandbox, Host }
#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct CommandTicket {
    pub id: String, pub root: String, pub command: String, pub shell: Shell, pub scope: Scope, pub timeout: u64,
    pub operation: String,
    pub needs_approval: bool, pub approved: bool, #[serde(skip)] pub created: Option<Instant>,
}
#[derive(Default)]
pub struct AccessRuntime { pub mode: AccessMode, pub tickets: HashMap<String, CommandTicket>, pub files: HashMap<String, crate::files::FileRequest> }
pub fn needs_approval(mode: AccessMode, scope: Scope) -> bool { mode == AccessMode::AlwaysAsk || (mode == AccessMode::Auto && scope == Scope::Host) }
fn access_mode_path(window: &WebviewWindow) -> Result<PathBuf> {
    let directory=window.app_handle().path().app_data_dir().map_err(|e|e.to_string())?;
    fs::create_dir_all(&directory).map_err(|e|e.to_string())?;
    Ok(directory.join("chat-access-mode.json"))
}
pub fn initial_access_mode(app: &tauri::AppHandle) -> AccessMode {
    let Ok(directory)=app.path().app_data_dir() else { return AccessMode::Auto; };
    fs::read(directory.join("chat-access-mode.json")).ok()
        .and_then(|bytes|serde_json::from_slice::<AccessMode>(&bytes).ok())
        .filter(|mode|*mode!=AccessMode::Full)
        .unwrap_or(AccessMode::Auto)
}
fn persist_access_mode(window: &WebviewWindow, mode: AccessMode) -> Result<()> {
    // Full host access intentionally remains a one-run choice.
    if mode==AccessMode::Full { return Ok(()); }
    let path=access_mode_path(window)?;
    let bytes=serde_json::to_vec(&mode).map_err(|e|e.to_string())?;
    fs::write(path,bytes).map_err(|e|e.to_string())
}
impl AccessRuntime {
    pub fn prepare(&mut self, root: &Path, command: String, shell: Shell, scope: Scope, timeout: u64) -> Result<CommandTicket> {
        if command.trim().is_empty() || command.chars().count() > 8000 || command.contains('\0') { return Err("Команда должна содержать от 1 до 8000 символов".into()); }
        if scope == Scope::Sandbox && shell == Shell::Cmd { return Err("CMD доступен только на компьютере Windows. В Docker-песочнице используйте PowerShell для Linux.".into()); }
        if scope == Scope::Host && shell == Shell::Python { return Err("Python запускается только в Docker-песочнице.".into()); }
        self.issue(root, command, shell, scope, timeout, "command", needs_approval(self.mode, scope))
    }
    pub fn prepare_python(&mut self, root: &Path, request: crate::python_tool::PythonRequest) -> Result<CommandTicket> {
        request.validate()?;
        let approval = !request.inputs.is_empty() || needs_approval(self.mode, Scope::Sandbox);
        let timeout = request.timeout;
        let command = serde_json::to_string(&request).map_err(|error| error.to_string())?;
        self.issue(root, command, Shell::Python, Scope::Sandbox, timeout, "run_python", approval)
    }
    fn issue(&mut self, root: &Path, command: String, shell: Shell, scope: Scope, timeout: u64, operation: &str, needs: bool) -> Result<CommandTicket> {
        self.tickets.retain(|_, ticket| ticket.created.map(|time| time.elapsed() < Duration::from_secs(300)).unwrap_or(false));
        self.files.retain(|id, _| self.tickets.contains_key(id));
        if self.tickets.len() >= 50 { return Err("Слишком много ожидающих команд".into()); }
        let ticket = CommandTicket { id: unique_id(), root: root.to_string_lossy().into_owned(), command, shell, scope, operation: operation.into(), timeout: timeout.clamp(1,120), needs_approval: needs, approved: !needs, created: Some(Instant::now()) };
        self.tickets.insert(ticket.id.clone(), ticket.clone()); Ok(ticket)
    }
    pub fn approve(&mut self, id: &str, allow: bool) -> Result<()> {
        if !allow { self.tickets.remove(id); self.files.remove(id); return Ok(()); }
        let ticket = self.tickets.get_mut(id).ok_or("Запрос разрешения устарел")?;
        if ticket.created.unwrap().elapsed() >= Duration::from_secs(300) { return Err("Запрос разрешения устарел".into()); }
        ticket.approved = true; Ok(())
    }
    pub fn consume(&mut self, id: &str, root: &Path, command: &str, timeout: u64) -> Result<CommandTicket> {
        let ticket = self.tickets.get(id).ok_or("Нужно подготовить и подтвердить команду")?;
        if !matches!(ticket.operation.as_str(), "command" | "run_python") { return Err("Разрешение выдано для записи файла, не для команды".into()); }
        if !ticket.approved || ticket.created.unwrap().elapsed() >= Duration::from_secs(300) || Path::new(&ticket.root) != root || ticket.command != command || ticket.timeout != timeout { return Err("Разрешение не соответствует команде или истекло".into()); }
        Ok(self.tickets.remove(id).unwrap())
    }
}
#[tauri::command]
pub fn code_access_status(window: WebviewWindow, state: State<'_, CodingRuntime>) -> Result<AccessMode> { main_window(&window)?; Ok(state.access.lock().map_err(|e|e.to_string())?.mode) }
#[tauri::command]
pub fn code_set_access(window: WebviewWindow, state: State<'_, CodingRuntime>, mode: AccessMode) -> Result<()> {
    main_window(&window)?;
    persist_access_mode(&window,mode)?;
    { let mut access=state.access.lock().map_err(|e|e.to_string())?; access.mode=mode; access.tickets.clear(); access.files.clear(); }
    for flag in state.jobs.lock().map_err(|e|e.to_string())?.values() { flag.store(true,std::sync::atomic::Ordering::Relaxed); }
    Ok(())
}
#[tauri::command]
pub fn code_prepare_command(window: WebviewWindow, state: State<'_, CodingRuntime>, root: String, command: String, shell: Shell, scope: Scope, timeout: u64) -> Result<CommandTicket> {
    main_window(&window)?; state.access.lock().map_err(|e|e.to_string())?.prepare(&root_path(&root)?,command,shell,scope,timeout)
}
#[tauri::command]
pub fn code_approve_command(window: WebviewWindow, state: State<'_, CodingRuntime>, id: String, allow: bool) -> Result<()> { main_window(&window)?; state.access.lock().map_err(|e|e.to_string())?.approve(&id,allow) }
pub fn sandbox_path(app: &tauri::AppHandle, root: &Path) -> Result<PathBuf> {
    use std::hash::{Hash,Hasher}; let mut hasher=std::collections::hash_map::DefaultHasher::new(); root.hash(&mut hasher);
    let base=app.path().app_data_dir().map_err(|e|e.to_string())?; std::fs::create_dir_all(&base).map_err(|e|e.to_string())?; let base=base.canonicalize().map_err(|e|e.to_string())?;
    let folder=base.join("agent-sandboxes").join(format!("{:x}",hasher.finish())); std::fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
    let canonical=folder.canonicalize().map_err(|e|e.to_string())?; if canonical != folder { return Err("Папка песочницы содержит перенаправление файловой системы".into()); } Ok(canonical)
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn policy_matrix() { for scope in [Scope::Sandbox,Scope::Host] { assert!(needs_approval(AccessMode::AlwaysAsk,scope)); assert!(!needs_approval(AccessMode::Full,scope)); } assert!(!needs_approval(AccessMode::Auto,Scope::Sandbox)); assert!(needs_approval(AccessMode::Auto,Scope::Host)); }
 #[test] fn python_uses_the_same_approval_but_cannot_run_on_the_host() {
     let root = std::env::temp_dir();
     let mut runtime = AccessRuntime::default();
     assert!(runtime.prepare(&root, "print(2+2)".into(), Shell::Python, Scope::Host, 10).is_err());
     let ticket = runtime.prepare(&root, "print(2+2)".into(), Shell::Python, Scope::Sandbox, 10).unwrap();
     assert!(ticket.needs_approval);
     runtime.approve(&ticket.id, true).unwrap();
     assert_eq!(runtime.consume(&ticket.id, &root, "print(2+2)", 10).unwrap().shell, Shell::Python);
 }
 #[test] fn approval_is_bound_and_single_use() { let root=std::env::temp_dir(); let mut runtime=AccessRuntime::default(); let ticket=runtime.prepare(&root,"echo hi".into(),Shell::Powershell,Scope::Host,60).unwrap(); assert!(runtime.consume(&ticket.id,&root,"echo hi",60).is_err()); runtime.approve(&ticket.id,true).unwrap(); assert!(runtime.consume(&ticket.id,&root,"echo changed",60).is_err()); assert!(runtime.consume(&ticket.id,&root,"echo hi",60).is_ok()); assert!(runtime.consume(&ticket.id,&root,"echo hi",60).is_err()); }
 #[test] fn cancelled_and_expired_tickets_do_not_execute() { let root=std::env::temp_dir(); let mut runtime=AccessRuntime::default(); let ticket=runtime.prepare(&root,"echo hi".into(),Shell::Powershell,Scope::Host,60).unwrap(); runtime.approve(&ticket.id,false).unwrap(); assert!(runtime.consume(&ticket.id,&root,"echo hi",60).is_err()); assert!(runtime.prepare(&root,"echo hi".into(),Shell::Cmd,Scope::Sandbox,60).is_err());
 let ticket=runtime.prepare(&root,"echo hi".into(),Shell::Powershell,Scope::Host,60).unwrap(); runtime.tickets.get_mut(&ticket.id).unwrap().created=Some(Instant::now()-Duration::from_secs(301)); assert!(runtime.approve(&ticket.id,true).is_err()); assert!(runtime.consume(&ticket.id,&root,"echo hi",60).is_err()); }
}
