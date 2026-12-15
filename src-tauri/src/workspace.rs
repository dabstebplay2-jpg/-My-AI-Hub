use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::{Component, Path, PathBuf}, sync::atomic::{AtomicU64, Ordering}, time::{SystemTime, UNIX_EPOCH}};
use tauri::{Manager, State, WebviewWindow};
use crate::CodingRuntime;

pub type Result<T> = std::result::Result<T, String>;
const MAX_FILE: u64 = 512 * 1024;
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
pub fn unique_id() -> String {
    format!("{:x}-{:x}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(), SEQUENCE.fetch_add(1, Ordering::Relaxed))
}
pub fn main_window(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" { return Err("Coding workspace доступен только главному окну".into()); }
    Ok(())
}
pub fn root_path(root: &str) -> Result<PathBuf> {
    let path = Path::new(root);
    if !path.is_absolute() { return Err("Выберите абсолютный путь рабочей папки".into()); }
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    if !path.is_dir() { return Err("Рабочая папка не найдена".into()); }
    Ok(path)
}
fn blocked(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    matches!(name.as_str(), ".git" | "node_modules" | "target" | "dist" | ".venv" | "venv" | "__pycache__" | ".ssh" | "id_rsa" | "id_ed25519")
        || (name.starts_with(".env") && !name.ends_with(".example") && !name.ends_with(".sample"))
        || name.ends_with(".pem") || name.ends_with(".p12") || name.ends_with(".key")
}
pub(crate) fn relative_path(path: &str) -> Result<PathBuf> {
    let normalized = path.replace('\\', "/");
    if normalized.contains(':') || normalized.contains('\0') { return Err("Недопустимый относительный путь".into()); }
    let path = PathBuf::from(normalized);
    #[cfg(windows)]
    for component in path.components() {
        if let Component::Normal(name) = component {
            let name = name.to_string_lossy(); let base = name.split('.').next().unwrap_or("").to_ascii_uppercase();
            if name.ends_with([' ', '.']) || matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (base.len() == 4 && (base.starts_with("COM") || base.starts_with("LPT")) && base.ends_with(['1','2','3','4','5','6','7','8','9'])) {
                return Err("Недопустимое имя файла Windows".into());
            }
        }
    }
    if path.is_absolute() || path.components().any(|p| !matches!(p, Component::Normal(_) | Component::CurDir)) {
        return Err("Путь должен оставаться внутри рабочей папки".into());
    }
    if path.components().any(|p| matches!(p, Component::Normal(name) if blocked(&name.to_string_lossy()))) { return Err("Служебные папки и файлы ключей исключены из coding workspace".into()); }
    Ok(path)
}
pub fn checked_path(root: &Path, relative: &str) -> Result<PathBuf> {
    let candidate = root.join(relative_path(relative)?);
    let mut ancestor = candidate.as_path();
    while fs::symlink_metadata(ancestor).is_err() {
        ancestor = ancestor.parent().ok_or("Не найден родительский каталог")?;
    }
    let canonical = ancestor.canonicalize().map_err(|e| e.to_string())?;
    if !canonical.starts_with(root) { return Err("Ссылка выводит путь за пределы рабочей папки".into()); }
    if ancestor == candidate { Ok(canonical) } else { Ok(candidate) }
}
fn read_optional(path: &Path) -> Result<Option<String>> {
    if !path.exists() { return Ok(None); }
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_FILE { return Err("Нужен текстовый файл размером до 512 КиБ".into()); }
    let text = fs::read_to_string(path).map_err(|_| "Файл не является текстом UTF-8".to_string())?;
    if text.contains('\0') { return Err("Двоичные файлы не поддерживаются".into()); }
    Ok(Some(text))
}
fn atomic_write(path: &Path, content: &str, check: impl FnOnce() -> Result<()>) -> Result<()> {
    let parent = path.parent().ok_or("Нет родительской папки")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temporary = parent.join(format!(".aihub-{}.pending", unique_id()));
    let result = (|| {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?; drop(file);
        if let Ok(metadata) = fs::metadata(path) { fs::set_permissions(&temporary, metadata.permissions()).map_err(|e| e.to_string())?; }
        check()?;
        fs::rename(&temporary, path).map_err(|e| e.to_string())
    })();
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result
}

// Check the version after preparing the temporary file, immediately before
// replacing or deleting the target. External editors do not hold our mutex.
fn update_file(root: &Path, relative: &str, expected: Option<&str>, target: Option<&str>) -> Result<()> {
    let path = checked_path(root, relative)?;
    let check = || {
        if checked_path(root, relative)? != path || read_optional(&path)?.as_deref() != expected {
            return Err(format!("Конфликт: {relative} изменён на диске"));
        }
        Ok(())
    };
    if let Some(text) = target {
        atomic_write(&path, text, check)
    } else {
        check()?;
        fs::remove_file(&path).map_err(|e| e.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry { pub name: String, pub path: String, pub directory: bool, pub size: u64 }
#[tauri::command]
pub fn code_list(window: WebviewWindow, root: String, path: String) -> Result<Vec<Entry>> {
    main_window(&window)?; let root = root_path(&root)?; let folder = checked_path(&root, &path)?;
    let mut entries = Vec::new();
    for item in fs::read_dir(folder).map_err(|e| e.to_string())?.take(2000) {
        let Ok(item) = item else { continue }; let name = item.file_name().to_string_lossy().into_owned();
        if blocked(&name) || name.starts_with(".aihub-") { continue; }
        let Ok(kind) = item.file_type() else { continue }; if kind.is_symlink() { continue; }
        entries.push(Entry { path: item.path().strip_prefix(&root).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/"), name, directory: kind.is_dir(), size: item.metadata().map(|m| m.len()).unwrap_or(0) });
    }
    entries.sort_by(|a, b| b.directory.cmp(&a.directory).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}
#[tauri::command]
pub fn code_read(window: WebviewWindow, root: String, path: String) -> Result<String> {
    main_window(&window)?; read_optional(&checked_path(&root_path(&root)?, &path)?)?.ok_or("Файл не найден".into())
}

#[derive(Serialize)]
pub struct SearchHit { pub path: String, pub line: usize, pub text: String }
#[derive(Serialize)]
pub struct SearchResult { pub hits: Vec<SearchHit>, pub visited: usize, pub limited: bool }
fn text_extension(path: &Path) -> bool {
    matches!(path.extension().and_then(|p| p.to_str()).unwrap_or("").to_ascii_lowercase().as_str(), "rs" | "ts" | "tsx" | "js" | "jsx" | "json" | "md" | "mdc" | "txt" | "py" | "toml" | "yaml" | "yml" | "css" | "scss" | "html" | "xml" | "go" | "java" | "c" | "cpp" | "h" | "cs" | "sql" | "sh" | "ps1" | "vue" | "svelte")
}
fn search_tree(root: &Path, folder: &Path, query: &str, depth: usize, result: &mut SearchResult) {
    if depth > 10 || result.visited >= 4000 || result.hits.len() >= 80 { result.limited = true; return; }
    let Ok(entries) = fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        if result.visited >= 4000 || result.hits.len() >= 80 { result.limited = true; break; }
        result.visited += 1;
        if blocked(&entry.file_name().to_string_lossy()) { continue; }
        let Ok(kind) = entry.file_type() else { continue }; if kind.is_symlink() { continue; }
        if kind.is_dir() { search_tree(root, &entry.path(), query, depth + 1, result); }
        else if text_extension(&entry.path()) {
            if let Ok(Some(content)) = read_optional(&entry.path()) {
                for (index, line) in content.lines().enumerate() {
                    if line.to_lowercase().contains(query) {
                        result.hits.push(SearchHit { path: entry.path().strip_prefix(root).unwrap_or(&entry.path()).to_string_lossy().replace('\\', "/"), line: index + 1, text: line.chars().take(300).collect() });
                        if result.hits.len() >= 80 { result.limited = true; break; }
                    }
                }
            }
        }
    }
}
#[tauri::command]
pub async fn code_search(window: WebviewWindow, root: String, query: String) -> Result<SearchResult> {
    main_window(&window)?;
    if query.trim().len() < 2 || query.len() > 200 { return Err("Запрос должен содержать от 2 до 200 символов".into()); }
    tauri::async_runtime::spawn_blocking(move || { let root = root_path(&root)?; let mut result = SearchResult { hits: vec![], visited: 0, limited: false }; search_tree(&root, &root, &query.to_lowercase(), 0, &mut result); Ok(result) }).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Rule { pub path: String, pub kind: String, pub scope: String, pub content: String }
fn add_rule(root: &Path, path: &Path, kind: &str, rules: &mut Vec<Rule>) {
    let relative = path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/");
    if rules.iter().any(|r| r.path == relative) || rules.len() >= 60 { return; }
    if let Ok(checked) = checked_path(root, &relative) {
        if let Ok(Some(content)) = read_optional(&checked) {
            if content.len() > 40_000 { return; }
            let scope = if kind == "instruction" { path.parent().unwrap_or(root).strip_prefix(root).unwrap_or(Path::new("")).to_string_lossy().replace('\\', "/") } else { String::new() };
            rules.push(Rule { path: relative, kind: kind.into(), scope, content });
        }
    }
}
#[tauri::command]
pub fn code_rules(window: WebviewWindow, root: String, paths: Vec<String>) -> Result<Vec<Rule>> {
    main_window(&window)?; let root = root_path(&root)?; let mut rules = Vec::new();
    add_rule(&root, &root.join("AGENTS.md"), "instruction", &mut rules);
    add_rule(&root, &root.join("CLAUDE.md"), "instruction", &mut rules);
    add_rule(&root, &root.join(".claude/CLAUDE.md"), "instruction", &mut rules);
    for relative in paths.iter().take(12) {
        let file = checked_path(&root, relative)?;
        let mut ancestors = file.parent().unwrap_or(&root).ancestors().take_while(|p| p.starts_with(&root)).collect::<Vec<_>>(); ancestors.reverse();
        for ancestor in ancestors { add_rule(&root, &ancestor.join("AGENTS.md"), "instruction", &mut rules); add_rule(&root, &ancestor.join("CLAUDE.md"), "instruction", &mut rules); }
    }
    if let Ok(entries) = fs::read_dir(root.join(".cursor/rules")) { for entry in entries.flatten().take(30) { if matches!(entry.path().extension().and_then(|s| s.to_str()), Some("md" | "mdc")) { add_rule(&root, &entry.path(), "cursor", &mut rules); } } }
    for directory in [".agents/skills", ".claude/skills", ".codex/skills", ".ai-hub/skills"] {
        if let Ok(entries) = fs::read_dir(root.join(directory)) { for entry in entries.flatten().take(30) { add_rule(&root, &entry.path().join("SKILL.md"), "skill", &mut rules); } }
    }
    if let Ok(entries) = fs::read_dir(root.join(".claude/commands")) { for entry in entries.flatten().take(30) { if entry.path().extension().and_then(|s| s.to_str()) == Some("md") { add_rule(&root, &entry.path(), "skill", &mut rules); } } }
    Ok(rules)
}

#[derive(Clone, Deserialize, Serialize)]
pub struct FileEdit { pub path: String, pub before: Option<String>, pub after: String }
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint { pub id: String, pub root: String, pub label: String, pub created_at: u64, pub status: String, pub edits: Vec<FileEdit> }
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSummary { id: String, root: String, label: String, created_at: u64, status: String, edits: Vec<CheckpointFile> }
#[derive(Deserialize, Serialize)]
pub struct CheckpointFile { path: String }
fn checkpoint_path(store: &Path, id: &str) -> Result<PathBuf> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') { return Err("Некорректный идентификатор контрольной точки".into()); }
    Ok(store.join(format!("{id}.json")))
}
fn save_checkpoint(store: &Path, checkpoint: &Checkpoint) -> Result<()> {
    atomic_write(&checkpoint_path(store, &checkpoint.id)?, &serde_json::to_string(checkpoint).map_err(|e| e.to_string())?, || Ok(()))
}
pub fn apply_edits(root: &Path, store: &Path, edits: Vec<FileEdit>, label: String) -> Result<Checkpoint> {
    if edits.is_empty() || edits.len() > 12 || edits.iter().map(|e| e.after.len() + e.before.as_ref().map_or(0, String::len)).sum::<usize>() > 3 * 1024 * 1024 { return Err("Разрешено до 12 файлов и 3 МиБ на набор изменений".into()); }
    let mut seen = std::collections::HashSet::new();
    for edit in &edits {
        let path = checked_path(root, &edit.path)?;
        if !seen.insert(path.clone()) { return Err("Один файл указан дважды".into()); }
        if edit.after.len() as u64 > MAX_FILE || edit.after.contains('\0') { return Err("Файл слишком большой или содержит двоичные данные".into()); }
        if read_optional(&path)? != edit.before { return Err(format!("Конфликт: {} изменён на диске. Перечитайте файл перед применением.", edit.path)); }
    }
    let mut checkpoint = Checkpoint { id: unique_id(), root: root.to_string_lossy().into_owned(), label: label.chars().take(160).collect(), created_at: SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64, status: "pending".into(), edits };
    save_checkpoint(store, &checkpoint)?;
    let mut written: Vec<&FileEdit> = Vec::new();
    for edit in &checkpoint.edits {
        let result = update_file(root, &edit.path, edit.before.as_deref(), Some(&edit.after));
        if let Err(error) = result {
            for previous in written.iter().rev() {
                let _ = update_file(root, &previous.path, Some(&previous.after), previous.before.as_deref());
            }
            checkpoint.status = "failed".into(); let _ = save_checkpoint(store, &checkpoint);
            return Err(format!("{error}. Контрольная точка: {}", checkpoint.id));
        }
        written.push(edit);
    }
    checkpoint.status = "applied".into(); save_checkpoint(store, &checkpoint)?; Ok(checkpoint)
}
fn restore_edits(root: &Path, checkpoint: &mut Checkpoint) -> Result<()> {
    let mut restored: Vec<&FileEdit> = Vec::new();
    for edit in checkpoint.edits.iter().rev() {
        let result: Result<bool> = (|| {
            // A retry can already have some files at the desired version.
            if read_optional(&checked_path(root, &edit.path)?)? == edit.before { return Ok(false); }
            update_file(root, &edit.path, Some(&edit.after), edit.before.as_deref())?;
            Ok(true)
        })();
        match result {
            Ok(true) => restored.push(edit),
            Ok(false) => continue,
            Err(error) => {
                let mut failed = Vec::new();
                for previous in restored.into_iter().rev() {
                    if let Err(reason) = update_file(root, &previous.path, previous.before.as_deref(), Some(&previous.after)) {
                        failed.push(format!("{} ({reason})", previous.path));
                    }
                }
                if !failed.is_empty() {
                    checkpoint.status = "partially_restored".into();
                    return Err(format!("Частичный откат: {} ({error}). Проверьте файлы: {}", edit.path, failed.join(", ")));
                }
                return Err(format!("Откат отменён: {} ({error})", edit.path));
            }
        }
    }
    Ok(())
}
pub fn restore_checkpoint(root: &Path, store: &Path, id: &str) -> Result<Checkpoint> {
    let mut checkpoint: Checkpoint = serde_json::from_str(&fs::read_to_string(checkpoint_path(store, id)?).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if Path::new(&checkpoint.root) != root { return Err("Контрольная точка относится к другой папке".into()); }
    for edit in &checkpoint.edits {
        let current = read_optional(&checked_path(root, &edit.path)?)?;
        if current.as_deref() != Some(edit.after.as_str()) && current != edit.before { return Err(format!("Конфликт отката: {} был изменён после контрольной точки", edit.path)); }
    }
    if let Err(error) = restore_edits(root, &mut checkpoint) {
        if checkpoint.status == "partially_restored" {
            save_checkpoint(store, &checkpoint).map_err(|e| format!("{error}. Статус не сохранён: {e}"))?;
        }
        return Err(error);
    }
    checkpoint.status = "restored".into();
    save_checkpoint(store, &checkpoint).map_err(|e| format!("Файлы восстановлены, но статус отката не сохранён: {e}"))?;
    Ok(checkpoint)
}
fn store_path(app: &tauri::AppHandle) -> Result<PathBuf> { Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("coding-checkpoints")) }
#[tauri::command]
pub fn code_apply(window: WebviewWindow, app: tauri::AppHandle, state: State<'_, CodingRuntime>, root: String, edits: Vec<FileEdit>, label: String) -> Result<Checkpoint> {
    main_window(&window)?; let _lock = state.edits.lock().map_err(|e| e.to_string())?; apply_edits(&root_path(&root)?, &store_path(&app)?, edits, label)
}
#[tauri::command]
pub fn code_restore(window: WebviewWindow, app: tauri::AppHandle, state: State<'_, CodingRuntime>, root: String, id: String) -> Result<Checkpoint> {
    main_window(&window)?; let _lock = state.edits.lock().map_err(|e| e.to_string())?; restore_checkpoint(&root_path(&root)?, &store_path(&app)?, &id)
}
fn list_checkpoints(root: &Path, store: &Path) -> Result<Vec<CheckpointSummary>> {
    let entries = match fs::read_dir(store) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut checkpoints = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") { continue; }
        if entry.metadata().map(|meta| !meta.is_file() || meta.len() > 7 * 1024 * 1024).unwrap_or(true) { continue; }
        let Ok(raw) = fs::read(path) else { continue };
        let Ok(summary) = serde_json::from_slice::<CheckpointSummary>(&raw) else { continue };
        if Path::new(&summary.root) != root { continue; }
        let index = checkpoints.partition_point(|item: &CheckpointSummary| item.created_at >= summary.created_at);
        if index < 30 {
            checkpoints.insert(index, summary);
            checkpoints.truncate(30);
        }
    }
    Ok(checkpoints)
}
#[tauri::command]
pub async fn code_checkpoints(window: WebviewWindow, app: tauri::AppHandle, root: String) -> Result<Vec<CheckpointSummary>> {
    main_window(&window)?;
    let store = store_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_checkpoints(&root_path(&root)?, &store)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self { let path = std::env::temp_dir().join(format!("aihub-workspace-test-{}", unique_id())); fs::create_dir_all(&path).unwrap(); Self(path.canonicalize().unwrap()) }
        fn root(&self) -> PathBuf { let path = self.0.join("project"); fs::create_dir_all(&path).unwrap(); path }
        fn store(&self) -> PathBuf { self.0.join("checkpoints") }
    }
    impl Drop for Fixture { fn drop(&mut self) { if self.0.starts_with(std::env::temp_dir().canonicalize().unwrap()) && self.0.file_name().unwrap().to_string_lossy().starts_with("aihub-workspace-test-") { let _ = fs::remove_dir_all(&self.0); } } }
    #[test]
    fn rejects_escape_paths_and_keys() {
        let fixture = Fixture::new(); let root = fixture.root();
        for path in ["../outside", "sub/../../outside", "C:/outside", "/outside", ".env", ".git/config", "node_modules/a.js", "secret.key"] { assert!(checked_path(&root, path).is_err(), "{path}"); }
        assert!(checked_path(&root, "src/new.ts").unwrap().starts_with(&root));
        assert!(checked_path(&root, ".env.example").is_ok());
        #[cfg(windows)] for path in ["sub/.. /outside", "NUL.txt", "COM1", ".git./config"] { assert!(checked_path(&root, path).is_err(), "{path}"); }
    }
    #[test]
    fn applies_multiple_files_and_restores_originals_including_new_files() {
        let fixture = Fixture::new(); let root = fixture.root(); fs::write(root.join("a.ts"), "old\r\nПривет").unwrap();
        let checkpoint = apply_edits(&root, &fixture.store(), vec![FileEdit { path: "a.ts".into(), before: Some("old\r\nПривет".into()), after: "new\nПривет".into() }, FileEdit { path: "src/new.ts".into(), before: None, after: "created".into() }], "test".into()).unwrap();
        assert_eq!(checkpoint.status, "applied"); assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "new\nПривет");
        assert!(fixture.store().join(format!("{}.json", checkpoint.id)).exists());
        assert_eq!(restore_checkpoint(&root, &fixture.store(), &checkpoint.id).unwrap().status, "restored");
        assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "old\r\nПривет"); assert!(!root.join("src/new.ts").exists());
        assert!(restore_checkpoint(&root, &fixture.store(), &checkpoint.id).is_ok());
    }
    #[test]
    fn baseline_conflict_changes_no_files() {
        let fixture = Fixture::new(); let root = fixture.root(); fs::write(root.join("a.ts"), "external edit").unwrap();
        assert!(apply_edits(&root, &fixture.store(), vec![FileEdit { path: "new.ts".into(), before: None, after: "new".into() }, FileEdit { path: "a.ts".into(), before: Some("old".into()), after: "new".into() }], "test".into()).is_err());
        assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "external edit"); assert!(!root.join("new.ts").exists());
    }
    #[test]
    fn restore_refuses_to_overwrite_later_edits_or_another_root() {
        let fixture = Fixture::new(); let root = fixture.root();
        let checkpoint = apply_edits(&root, &fixture.store(), vec![FileEdit { path: "a.ts".into(), before: None, after: "new".into() }], "test".into()).unwrap();
        fs::write(root.join("a.ts"), "later").unwrap();
        assert!(restore_checkpoint(&root, &fixture.store(), &checkpoint.id).is_err()); assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "later");
        assert!(restore_checkpoint(&fixture.0, &fixture.store(), &checkpoint.id).is_err());
        assert!(restore_checkpoint(&root, &fixture.store(), "../../escape").is_err());
    }
    #[test]
    fn late_restore_conflict_preserves_external_changes_and_compensates_prior_files() {
        let fixture = Fixture::new();
        let root = fixture.root();
        fs::write(root.join("changed.txt"), "old").unwrap();
        let mut checkpoint = apply_edits(&root, &fixture.store(), vec![
            FileEdit { path: "late.txt".into(), before: None, after: "added".into() },
            FileEdit { path: "changed.txt".into(), before: Some("old".into()), after: "changed".into() },
            FileEdit { path: "new.txt".into(), before: None, after: "new".into() },
            FileEdit { path: "already.txt".into(), before: None, after: "gone".into() },
        ], "test".into()).unwrap();

        // Simulate a retry, followed by an external save after preflight.
        fs::remove_file(root.join("already.txt")).unwrap();
        fs::write(root.join("late.txt"), "external").unwrap();
        let error = restore_edits(&root, &mut checkpoint).unwrap_err();
        assert!(error.contains("Конфликт"));
        assert_eq!(fs::read_to_string(root.join("late.txt")).unwrap(), "external");
        assert_eq!(fs::read_to_string(root.join("changed.txt")).unwrap(), "changed");
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "new");
        assert!(!root.join("already.txt").exists());
        assert_eq!(checkpoint.status, "applied");
    }

    #[test]
    fn lists_newest_thirty_across_the_entire_shared_checkpoint_store() {
        let fixture = Fixture::new();
        let root = fixture.root();
        let store = fixture.store();
        assert!(list_checkpoints(&root, &store).unwrap().is_empty());
        fs::create_dir(&store).unwrap();
        for i in 0..1032 {
            fs::write(store.join(format!("{i:x}.json")), "{}").unwrap();
        }
        // Do not assume a directory traversal order. Put this project's
        // newest entries beyond the first thousand in the observed order.
        for (i, entry) in fs::read_dir(&store).unwrap().enumerate() {
            let path = entry.unwrap().path();
            let checkpoint = Checkpoint {
                id: path.file_stem().unwrap().to_string_lossy().into_owned(),
                root: if i < 1000 { "other".into() } else { root.to_string_lossy().into_owned() },
                label: "test".into(), created_at: i as u64, status: "applied".into(), edits: vec![],
            };
            fs::write(path, serde_json::to_vec(&checkpoint).unwrap()).unwrap();
        }
        let summaries = list_checkpoints(&root, &store).unwrap();
        assert_eq!(summaries.iter().map(|item| item.created_at).collect::<Vec<_>>(), (1002..1032).rev().collect::<Vec<u64>>());
    }

    #[test]
    fn failed_batch_rolls_back_prior_writes_and_keeps_checkpoint() {
        let fixture = Fixture::new(); let root = fixture.root(); fs::write(root.join("a.ts"), "old").unwrap();
        let result = apply_edits(&root, &fixture.store(), vec![FileEdit { path: "a.ts".into(), before: Some("old".into()), after: "changed".into() }, FileEdit { path: "a.ts/nested.ts".into(), before: None, after: "impossible".into() }], "test".into());
        assert!(result.is_err()); assert_eq!(fs::read_to_string(root.join("a.ts")).unwrap(), "old");
        let checkpoint: Checkpoint = serde_json::from_str(&fs::read_to_string(fs::read_dir(fixture.store()).unwrap().next().unwrap().unwrap().path()).unwrap()).unwrap(); assert_eq!(checkpoint.status, "failed");
    }
    #[test]
    fn searches_text_with_line_numbers_and_excludes_service_directories() {
        let fixture = Fixture::new(); let root = fixture.root(); fs::create_dir_all(root.join("node_modules")).unwrap();
        fs::write(root.join("a.ts"), "first\nПривет needle\nthird").unwrap(); fs::write(root.join("node_modules/hidden.ts"), "needle").unwrap(); fs::write(root.join(".env"), "needle").unwrap();
        let mut result = SearchResult { hits: vec![], visited: 0, limited: false }; search_tree(&root, &root, "needle", 0, &mut result);
        assert_eq!(result.hits.len(), 1); assert_eq!(result.hits[0].line, 2); assert_eq!(result.hits[0].path, "a.ts");
    }
    #[cfg(windows)]
    #[test]
    fn rejects_directory_junctions_pointing_outside_the_project() {
        use std::os::windows::process::CommandExt;
        let fixture = Fixture::new(); let root = fixture.root(); let outside = fixture.0.join("outside"); fs::create_dir(&outside).unwrap();
        let printable = |path: &Path| path.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let result = std::process::Command::new("cmd.exe").args(["/C", "mklink", "/J", &printable(&root.join("link")), &printable(&outside)]).creation_flags(0x08000000).output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        assert!(checked_path(&root, "link/new.ts").is_err());
        // Remove the junction itself while both the fixture and target are still known.
        fs::remove_dir(root.join("link")).unwrap(); assert!(outside.exists());
    }
    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_pointing_outside_the_project() {
        let fixture = Fixture::new(); let root = fixture.root(); fs::create_dir(fixture.0.join("outside")).unwrap(); std::os::unix::fs::symlink(fixture.0.join("outside"), root.join("link")).unwrap();
        assert!(checked_path(&root, "link/file.ts").is_err());
    }
}
