//! Literal UTF-8 writes, bound to the same native access policy as host commands.
use std::{fs, io::Write, path::{Path, PathBuf}, time::Duration};
use serde::Serialize;
use tauri::{State, WebviewWindow};
use crate::{access::{AccessRuntime, CommandTicket, Shell, Scope}, workspace::{main_window, root_path, Result}, CodingRuntime};

pub struct FileRequest { path: PathBuf, content: String }
#[derive(Debug, Serialize)]
#[serde(rename_all="PascalCase")]
pub struct FileReceipt { full_name: String, length: usize, words: usize, verified: bool }

fn target(root: &Path, path: &str) -> Result<PathBuf> {
    if path.contains('\0') || path.len() > 4096 { return Err("Некорректный путь файла".into()); }
    let supplied = Path::new(path);
    let candidate = if supplied.is_absolute() { supplied.to_path_buf() } else { root.join(supplied) };
    let name = candidate.file_name().ok_or("Не указано имя файла")?.to_string_lossy();
    let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty() || name.ends_with([' ', '.']) || name.contains([':', '*', '?', '"', '<', '>', '|'])
        || matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len()==4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.ends_with(['1','2','3','4','5','6','7','8','9'])) {
        return Err("Недопустимое имя файла".into());
    }
    let parent = candidate.parent().ok_or("Не указана папка")?.canonicalize().map_err(|e|e.to_string())?;
    if !parent.is_dir() { return Err("Папка не существует".into()); }
    let destination = parent.join(name.as_ref());
    if fs::symlink_metadata(&destination).is_ok() { return Err("Файл уже существует. Перезапись запрещена".into()); }
    Ok(destination)
}

impl AccessRuntime {
    pub fn prepare_file(&mut self, root: &Path, path: &str, content: String) -> Result<CommandTicket> {
        if content.len() > 1024*1024 || content.contains('\0') { return Err("Нужен UTF-8 текст размером до 1 МиБ без NUL".into()); }
        let path = target(root, path)?;
        let description = format!("Создать НОВЫЙ файл: {}\nUTF-8 · {} байт · {} слов\nСуществующие файлы не заменяются.", path.display(), content.len(), content.split_whitespace().count());
        let mut ticket = self.prepare(root, description, Shell::Powershell, Scope::Host, 60)?;
        ticket.operation = "create_file".into();
        // In Auto mode, an explicit create-file request inside the selected
        // workspace is safe to fulfill directly: target() rejects overwrites,
        // and the canonical parent keeps the write under that workspace.
        if self.mode == crate::access::AccessMode::Auto && path.starts_with(root) {
            ticket.needs_approval = false;
            ticket.approved = true;
        }
        self.tickets.insert(ticket.id.clone(), ticket.clone());
        self.files.insert(ticket.id.clone(), FileRequest {path, content});
        Ok(ticket)
    }
    pub fn consume_file(&mut self, id: &str, root: &Path) -> Result<FileRequest> {
        let ticket = self.tickets.get(id).ok_or("Запрос записи устарел")?;
        if ticket.operation != "create_file" || !ticket.approved || Path::new(&ticket.root) != root
            || ticket.created.map(|t|t.elapsed()>=Duration::from_secs(300)).unwrap_or(true) {
            return Err("Нужно действующее разрешение на этот файл".into());
        }
        self.tickets.remove(id);
        self.files.remove(id).ok_or("Данные записи не найдены".into())
    }
}

fn write_new(request: FileRequest) -> Result<FileReceipt> {
    // Recheck the resolved target and use OS-level create_new to reject races/overwrites.
    let parent = request.path.parent().ok_or("Нет папки")?;
    if parent.canonicalize().map_err(|e|e.to_string())? != parent { return Err("Путь папки изменился после подтверждения".into()); }
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&request.path).map_err(|e|e.to_string())?;
    file.write_all(request.content.as_bytes()).map_err(|e|format!("Неполная запись: {e}"))?;
    file.sync_all().map_err(|e|e.to_string())?;
    drop(file);
    let actual = fs::read(&request.path).map_err(|e|e.to_string())?;
    if actual != request.content.as_bytes() { return Err("Не удалось подтвердить содержимое записанного файла".into()); }
    Ok(FileReceipt { full_name: request.path.to_string_lossy().into_owned(), length: actual.len(), words: request.content.split_whitespace().count(), verified: true })
}

#[tauri::command]
pub fn chat_prepare_file(window: WebviewWindow, state: State<'_, CodingRuntime>, root: String, path: String, content: String) -> Result<CommandTicket> {
    main_window(&window)?;
    state.access.lock().map_err(|e|e.to_string())?.prepare_file(&root_path(&root)?, &path, content)
}
#[tauri::command]
pub fn chat_write_file(window: WebviewWindow, state: State<'_, CodingRuntime>, root: String, grant: String) -> Result<FileReceipt> {
    main_window(&window)?;
    let _edit = state.edits.lock().map_err(|e|e.to_string())?;
    let request = state.access.lock().map_err(|e|e.to_string())?.consume_file(&grant, &root_path(&root)?)?;
    write_new(request)
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn large_literal_utf8_requires_approval_and_never_overwrites() {
        let folder=std::env::temp_dir().join(format!("dabsteb-file-{}",crate::workspace::unique_id()));
        fs::create_dir(&folder).unwrap(); let root=folder.canonicalize().unwrap();
        let content="Привет ₽ <html> ' \" $() ` & \\ \n".repeat(3000);
        let mut access=AccessRuntime::default();
        let ticket=access.prepare_file(&root,"тест.html",content.clone()).unwrap();
        assert!(ticket.needs_approval); assert!(access.consume_file(&ticket.id,&root).is_err());
        access.approve(&ticket.id,true).unwrap();
        assert!(access.consume(&ticket.id,&root,&ticket.command,60).is_err());
        let receipt=write_new(access.consume_file(&ticket.id,&root).unwrap()).unwrap();
        assert!(receipt.verified); assert_eq!(receipt.length,content.len());
        assert_eq!(fs::read_to_string(root.join("тест.html")).unwrap(),content);
        assert!(access.consume_file(&ticket.id,&root).is_err());
        assert!(access.prepare_file(&root,"тест.html","replacement".into()).is_err());
        fs::remove_file(root.join("тест.html")).unwrap(); fs::remove_dir(root).unwrap();
    }
    #[test] fn refusal_full_access_and_create_race() {
        let folder=std::env::temp_dir().join(format!("dabsteb-file-{}",crate::workspace::unique_id()));
        fs::create_dir(&folder).unwrap(); let root=folder.canonicalize().unwrap();
        let mut access=AccessRuntime::default();
        let ticket=access.prepare_file(&root,"a.txt","new".into()).unwrap(); access.approve(&ticket.id,false).unwrap();
        assert!(access.consume_file(&ticket.id,&root).is_err());
        access.mode=crate::access::AccessMode::Full;
        let ticket=access.prepare_file(&root,"a.txt","new".into()).unwrap(); assert!(!ticket.needs_approval);
        fs::write(root.join("a.txt"),"original").unwrap();
        assert!(write_new(access.consume_file(&ticket.id,&root).unwrap()).is_err());
        assert_eq!(fs::read_to_string(root.join("a.txt")).unwrap(),"original");
        fs::remove_file(root.join("a.txt")).unwrap(); fs::remove_dir(root).unwrap();
    }
}
