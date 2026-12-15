use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::atomic::{AtomicBool, Ordering}};
use tauri::{State, WebviewWindow};
use crate::{access::CommandTicket, CodingRuntime, workspace::{main_window, relative_path, root_path, Result}};

const INPUT_LIMIT: u64 = 8 * 1024 * 1024;
const OUTPUT_LIMIT: usize = 512 * 1024;
pub const RUNNER: &str = include_str!("python_tool_runner.py");

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PythonEnvironment { #[default] Standard, Data }

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct PythonRequest {
    code: String,
    #[serde(default)]
    pub inputs: Vec<String>,
    #[serde(default)]
    outputs: Vec<String>,
    pub timeout: u64,
    #[serde(default)]
    environment: PythonEnvironment,
}

fn validate_paths(paths: &[String], nested: bool) -> Result<()> {
    if paths.len() > 8 { return Err("Python принимает до восьми входов и восьми результатов".into()); }
    let mut names = std::collections::HashSet::new();
    for path in paths {
        if path.len() > 240 || !names.insert(path.to_lowercase()) || (!nested && path.contains('/')) {
            return Err("Используйте уникальные относительные имена длиной до 240 байт".into());
        }
        for component in path.split('/') {
            if component.is_empty() || matches!(component, "." | "..")
                || component.contains(['\\', ':', '<', '>', '|', '*', '?', '"'])
                || component.chars().any(char::is_control) || component.ends_with([' ', '.']) {
                return Err("Путь к файлу Python должен быть относительным и без ссылок вверх".into());
            }
            #[cfg(windows)]
            crate::real_model_files::file_name(component)?;
        }
        relative_path(path)?;
    }
    Ok(())
}

impl PythonRequest {
    pub fn image(&self) -> &'static str {
        match self.environment {
            PythonEnvironment::Standard => crate::processes::PYTHON_IMAGE,
            PythonEnvironment::Data => crate::processes::DATA_IMAGE,
        }
    }

    pub fn validate(&self) -> Result<()> {
        if self.code.trim().is_empty() || self.code.chars().count() > 12000 || self.code.contains('\0')
            || !(1..=90).contains(&self.timeout) {
            return Err("Укажите код Python до 12000 символов и тайм-аут от 1 до 90 секунд".into());
        }
        validate_paths(&self.inputs, true)?;
        validate_paths(&self.outputs, false)
    }

    pub fn payload(&self, root: &Path, cancel: &AtomicBool) -> Result<String> {
        self.validate()?;
        let mut files = serde_json::Map::new();
        let mut remaining = INPUT_LIMIT;
        for path in &self.inputs {
            if cancel.load(Ordering::Relaxed) { return Err("Запуск Python отменён".into()); }
            let bytes = read_input(root, path, remaining)?;
            remaining -= bytes.len() as u64;
            files.insert(path.clone(), STANDARD.encode(bytes).into());
        }
        Ok(serde_json::json!({"code":self.code,"inputs":files,"outputs":self.outputs}).to_string())
    }
}

#[cfg(windows)]
fn read_input(root: &Path, path: &str, limit: u64) -> Result<Vec<u8>> {
    crate::real_model_files::read_python_input(root, Path::new(path), limit)
}

#[cfg(not(windows))]
fn read_input(_: &Path, _: &str, _: u64) -> Result<Vec<u8>> {
    Err("Передача файлов Python требует нативного разрешения Windows".into())
}

#[derive(Deserialize, Serialize)]
pub struct PythonFile { pub name: String, pub base64: String }

#[derive(Deserialize)]
struct RunnerResult {
    code: i32,
    stdout: String,
    stderr: String,
    truncated: bool,
    files: Vec<PythonFile>,
}

pub fn unpack(request: &PythonRequest, mut execution: crate::processes::Execution) -> Result<crate::processes::Execution> {
    if execution.status != "completed" || execution.code != Some(0) { return Ok(execution); }
    let data: RunnerResult = serde_json::from_str(&execution.stdout)
        .map_err(|_| "Песочница Python вернула неполный или некорректный результат")?;
    let mut total = 0;
    let mut names = std::collections::HashSet::new();
    for file in &data.files {
        if !request.outputs.contains(&file.name) || !names.insert(&file.name) {
            return Err("Песочница Python вернула незапрошенный файл".into());
        }
        total += STANDARD.decode(&file.base64).map_err(|_| "Некорректный файл Python")?.len();
    }
    if total > OUTPUT_LIMIT { return Err("Файлы Python превысили общий лимит 512 КиБ".into()); }
    execution.code = Some(data.code);
    execution.stdout = data.stdout;
    execution.stderr = data.stderr;
    execution.truncated |= data.truncated;
    execution.files = data.files;
    Ok(execution)
}

#[tauri::command]
pub fn code_prepare_python(window: WebviewWindow, state: State<'_, CodingRuntime>, root: String, request: PythonRequest) -> Result<CommandTicket> {
    main_window(&window)?;
    state.access.lock().map_err(|error| error.to_string())?.prepare_python(&root_path(&root)?, request)
}
