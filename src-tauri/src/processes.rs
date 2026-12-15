use serde::Serialize;
use std::{collections::{HashMap, HashSet}, io::{Read, Write}, path::Path, process::{Child, Command, Stdio}, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicUsize, Ordering}}, thread, time::{Duration, Instant}};
use tauri::{ipc::Channel, State, WebviewWindow};
use crate::{CodingRuntime, workspace::{Result, main_window, root_path}};

const MAX_OUTPUT: usize = 1024 * 1024;
pub(crate) const PYTHON_IMAGE: &str = "python:3.12-slim";
pub(crate) const DATA_IMAGE: &str = "dd-execution:3";
#[derive(Clone, Serialize)]
pub struct TerminalChunk { pub stream: String, pub text: String }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Execution {
    pub code: Option<i32>, pub stdout: String, pub stderr: String, pub status: String, pub truncated: bool, pub elapsed_ms: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<crate::python_tool::PythonFile>,
}

#[cfg(windows)]
struct ProcessGroup(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
impl ProcessGroup {
    fn attach(child: &mut Child) -> Result<Self> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::{Foundation::CloseHandle, System::JobObjects::*};
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() { let _ = child.kill(); return Err(std::io::Error::last_os_error().to_string()); }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(handle, JobObjectExtendedLimitInformation, &info as *const _ as *const _, std::mem::size_of_val(&info) as u32) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle() as _) == 0 {
                let error = std::io::Error::last_os_error().to_string(); let _ = child.kill(); let _ = child.wait(); CloseHandle(handle); return Err(error);
            }
            Ok(Self(handle))
        }
    }
    fn terminate(&self) { unsafe { windows_sys::Win32::System::JobObjects::TerminateJobObject(self.0, 1); } }
}
#[cfg(windows)]
impl Drop for ProcessGroup { fn drop(&mut self) { self.terminate(); unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0); } } }

#[cfg(unix)]
struct ProcessGroup(i32);
#[cfg(unix)]
impl ProcessGroup {
    fn attach(child: &mut Child) -> Result<Self> { Ok(Self(child.id() as i32)) }
    fn terminate(&self) { unsafe { libc::kill(-self.0, libc::SIGKILL); } }
}
#[cfg(unix)]
impl Drop for ProcessGroup { fn drop(&mut self) { self.terminate(); } }

fn stream_output(mut reader: impl Read, stream: &str, budget: Arc<AtomicUsize>, channel: Option<Channel<TerminalChunk>>) -> String {
    let mut buffer = [0; 4096]; let mut collected = Vec::new(); let mut pending = Vec::new();
    while let Ok(count) = reader.read(&mut buffer) {
        if count == 0 { break; }
        let used = budget.fetch_add(count, Ordering::Relaxed);
        let keep = MAX_OUTPUT.saturating_sub(used).min(count);
        if keep == 0 { continue; } // Continue draining pipes so verbose child processes cannot deadlock.
        collected.extend_from_slice(&buffer[..keep]); pending.extend_from_slice(&buffer[..keep]);
        let complete = match std::str::from_utf8(&pending) { Ok(_) => pending.len(), Err(error) if error.error_len().is_none() => error.valid_up_to(), Err(_) => pending.len() };
        if complete > 0 {
            if let Some(channel) = &channel { let _ = channel.send(TerminalChunk { stream: stream.into(), text: String::from_utf8_lossy(&pending[..complete]).into_owned() }); }
            pending.drain(..complete);
        }
    }
    String::from_utf8_lossy(&collected).into_owned()
}

fn execute_program(root: &Path, program: &str, args: &[String], timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>) -> Result<Execution> {
    execute_program_with_input(root, program, args, timeout, cancel, channel, None)
}

fn execute_program_with_input(root: &Path, program: &str, args: &[String], timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>, input: Option<&str>) -> Result<Execution> {
    let started = Instant::now();
    if cancel.load(Ordering::Relaxed) { return Ok(Execution { code: None, stdout: String::new(), stderr: String::new(), status: "cancelled".into(), truncated: false, elapsed_ms: 0, files: Vec::new() }); }
    let mut command = Command::new(program);
    command.args(args).current_dir(root).stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped()).env("NO_COLOR", "1");
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW); }
    #[cfg(unix)] { use std::os::unix::process::CommandExt; unsafe { command.pre_exec(|| { if libc::setsid() < 0 { return Err(std::io::Error::last_os_error()); } Ok(()) }); } }
    let mut child = command.spawn().map_err(|error| format!("Не удалось запустить {program}: {error}"))?;
    let group = ProcessGroup::attach(&mut child)?;
    let writer = input.zip(child.stdin.take()).map(|(input, mut stdin)| {
        let input = input.as_bytes().to_vec();
        thread::spawn(move || stdin.write_all(&input))
    });
    let stdout = child.stdout.take().ok_or("Нет канала stdout")?;
    let stderr = child.stderr.take().ok_or("Нет канала stderr")?;
    let budget = Arc::new(AtomicUsize::new(0));
    let (out_budget, err_budget) = (budget.clone(), budget.clone()); let err_channel = channel.clone();
    let out = thread::spawn(move || stream_output(stdout, "stdout", out_budget, channel));
    let err = thread::spawn(move || stream_output(stderr, "stderr", err_budget, err_channel));
    let mut status = "completed";
    let exit = loop {
        if cancel.load(Ordering::Relaxed) || started.elapsed() >= Duration::from_secs(timeout) {
            status = if cancel.load(Ordering::Relaxed) { "cancelled" } else { "timeout" };
            group.terminate(); let _ = child.kill(); break child.wait().map_err(|e| e.to_string())?;
        }
        match child.try_wait().map_err(|e| e.to_string())? { Some(exit) => break exit, None => thread::sleep(Duration::from_millis(30)) }
    };
    // Also close children of a shell that exits before its background process finishes.
    group.terminate();
    if let Some(writer) = writer { let _ = writer.join(); }
    Ok(Execution { code: exit.code(), stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default(), status: status.into(), truncated: budget.load(Ordering::Relaxed) > MAX_OUTPUT, elapsed_ms: started.elapsed().as_millis() as u64, files: Vec::new() })
}

#[cfg(test)]
pub fn execute_shell(root: &Path, command: &str, timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>) -> Result<Execution> {
    execute_selected_shell(root,command,timeout,cancel,channel,crate::access::Shell::Powershell)
}
pub fn execute_selected_shell(root: &Path, command: &str, timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>, shell: crate::access::Shell) -> Result<Execution> {
    if shell == crate::access::Shell::Python { return Err("Python запускается только в Docker-песочнице.".into()); }
    if command.trim().is_empty() || command.chars().count() > 8000 || command.contains('\0') { return Err("Введите команду длиной до 8000 символов".into()); }
    #[cfg(windows)] let (_program, args) = if shell == crate::access::Shell::Cmd { ("cmd.exe",vec!["/D".into(),"/S".into(),"/C".into(),format!("chcp 65001 >nul & {command}")]) } else { ("powershell.exe", vec!["-NoLogo".into(), "-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), format!("[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; $ErrorActionPreference='Stop'; try {{ & {{ {command}\n }}; if (-not $?) {{ exit 1 }}; if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }} }} catch {{ [Console]::Error.WriteLine($_.ToString()); exit 1 }}")]) };
    #[cfg(unix)] let (program, args) = ("sh", vec!["-lc".into(), command.into()]);
    #[cfg(windows)] let program=std::path::PathBuf::from(std::env::var_os("WINDIR").unwrap_or_else(||"C:\\Windows".into())).join(if shell == crate::access::Shell::Cmd { "System32/cmd.exe" } else { "System32/WindowsPowerShell/v1.0/powershell.exe" }).to_string_lossy().into_owned();
    execute_program(root, &program, &args, timeout.clamp(1, 120), cancel, channel)
}

const SANDBOX_LABEL: &str = "local.aihub.desktop.task";

fn docker_cli() -> Result<String> {
    #[cfg(windows)] let docker={
        let candidates=[std::env::var_os("LOCALAPPDATA").map(|p|std::path::PathBuf::from(p).join("Programs/DockerDesktop/resources/bin/docker.exe")),std::env::var_os("ProgramFiles").map(|p|std::path::PathBuf::from(p).join("Docker/Docker/resources/bin/docker.exe"))];
        candidates.into_iter().flatten().find(|path|path.is_file()).ok_or("Docker Desktop CLI не найден в стандартном каталоге установки")?.to_string_lossy().into_owned()
    };
    #[cfg(not(windows))]
    let docker = ["/usr/bin/docker", "/usr/local/bin/docker"].into_iter()
        .find(|path| Path::new(path).is_file())
        .ok_or("Docker CLI не найден")?.to_owned();
    Ok(docker)
}

fn python_environments(tags: &str) -> Vec<String> {
    [(PYTHON_IMAGE, "standard"), (DATA_IMAGE, "data")].into_iter()
        .filter(|(image, _)| tags.lines().any(|tag| tag == *image))
        .map(|(_, mode)| mode.to_owned())
        .collect()
}

#[tauri::command]
pub async fn code_python_environments(window: WebviewWindow, shutdown: State<'_, crate::shutdown::Shutdown>) -> Result<Vec<String>> {
    main_window(&window)?;
    shutdown.check_running()?;
    tauri::async_runtime::spawn_blocking(|| -> Result<Vec<String>> {
        let docker = docker_cli()?;
        let args = [
            "image".into(), "ls".into(), "--format".into(), "{{.Repository}}:{{.Tag}}".into(),
            "--filter".into(), format!("reference={PYTHON_IMAGE}"),
            "--filter".into(), format!("reference={DATA_IMAGE}"),
        ];
        let response = execute_program(&std::env::temp_dir(), &docker, &args, 3, Arc::new(AtomicBool::new(false)), None)?;
        if response.status != "completed" || response.code != Some(0) {
            return Err("Не удалось проверить образы Python. Запустите Docker Desktop с контейнерами Linux.".into());
        }
        Ok(python_environments(&response.stdout))
    }).await.map_err(|e| e.to_string())?
}

#[derive(Debug, PartialEq)]
enum Creation { Created, Rejected, Unknown }

fn creation_state(created: &Execution) -> Creation {
    match (created.status.as_str(), created.code) {
        ("completed", Some(0)) => Creation::Created,
        ("completed", Some(_)) if created.stdout.trim().is_empty() => Creation::Rejected,
        // Timeout, cancellation or a partial response may race daemon-side creation.
        _ => Creation::Unknown,
    }
}

fn missing_container(result: &Execution) -> bool {
    let error = result.stderr.to_ascii_lowercase();
    result.status == "completed" && (error.contains("no such object") || error.contains("no such container"))
}

fn remove_sandbox(folder: &Path, docker: &str, name: &str, deadline: Instant) -> Result<()> {
    let run = |args: &[String]| {
        let remaining = deadline.saturating_duration_since(Instant::now()).as_secs();
        if remaining == 0 { return Err("Истёк срок очистки Docker-песочницы.".into()); }
        execute_program(folder, docker, args, remaining, Arc::new(AtomicBool::new(false)), None)
    };
    let format = format!("{{{{ index .Config.Labels \"{SANDBOX_LABEL}\" }}}} {{{{.Id}}}}");
    let inspected = run(&["container".into(), "inspect".into(), "--format".into(), format, name.into()])?;
    if missing_container(&inspected) { return Ok(()); }
    let mut fields = inspected.stdout.split_whitespace();
    let label = fields.next();
    let id = fields.next().filter(|id| id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if let Some(id) = id.filter(|_| inspected.code == Some(0) && label == Some(name) && fields.next().is_none()) {
        // Remove the verified immutable ID, even if the name is reassigned later.
        let removed = run(&["container".into(), "rm".into(), "-f".into(), id.into()])?;
        if removed.code == Some(0) || missing_container(&removed) { return Ok(()); }
    }
    Err(format!("Не удалось подтвердить или очистить Docker-песочницу {name}."))
}

#[cfg(windows)]
pub(crate) fn cleanup_sandboxes(sandboxes: &Mutex<HashSet<String>>) -> Result<()> {
    let names = sandboxes.lock().map_err(|e| e.to_string())?.clone();
    if names.is_empty() { return Ok(()); }
    let docker = docker_cli()?;
    let directory = std::env::temp_dir();
    let deadline = Instant::now() + Duration::from_secs(8);
    for name in names {
        remove_sandbox(&directory, &docker, &name, deadline)?;
        sandboxes.lock().map_err(|e| e.to_string())?.remove(&name);
    }
    Ok(())
}

#[cfg(test)]
fn execute_sandbox(folder: &Path, command: &str, timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>, shell: crate::access::Shell) -> Result<Execution> {
    run_sandbox(folder, command, timeout, cancel, channel, shell, &Mutex::new(HashSet::new()), None)
}

fn run_sandbox(folder: &Path, command: &str, timeout: u64, cancel: Arc<AtomicBool>, channel: Option<Channel<TerminalChunk>>, shell: crate::access::Shell, sandboxes: &Mutex<HashSet<String>>, python_image: Option<&str>) -> Result<Execution> {
    let docker = docker_cli()?;
    let name=format!("aihub-{}",crate::workspace::unique_id());
    let python = shell == crate::access::Shell::Python;
    let image = if python { python_image.unwrap_or(PYTHON_IMAGE) } else { crate::access::IMAGE };
    let mut args = vec!["create".into(), "--rm".into(), "--name".into(), name.clone(), "--label".into(), format!("{SANDBOX_LABEL}={name}"), "--network=none".into(),
        "--read-only".into(), "--cap-drop=ALL".into(), "--security-opt=no-new-privileges".into(),
        "--cpus=1".into(), "--user=65534:65534".into(), "--env=HOME=/tmp".into(), "--entrypoint=timeout".into()];
    if python {
        args.extend(["--pull=never", "-i", "--log-driver=none", "--memory=256m", "--memory-swap=256m",
            "--pids-limit=32", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777", "--workdir=/tmp"].map(str::to_owned));
    } else {
        let source = folder.to_string_lossy();
        let source = source.trim_start_matches(r"\\?\");
        if source.contains(',') { return Err("Docker: путь песочницы не должен содержать запятую".into()); }
        args.extend(["--memory=512m", "--pids-limit=128", "--tmpfs=/tmp:rw,nosuid,size=64m",
            "--env=POWERSHELL_TELEMETRY_OPTOUT=1", "--mount"].map(str::to_owned));
        args.push(format!("type=bind,source={source},target=/workspace"));
        args.push("--workdir=/workspace".into());
    }
    args.extend([image.into(), "--signal=KILL".into(), format!("{}s", timeout.clamp(1, 120) + 5)]);
    if python_image.is_some() { args.extend(["python", "-I", "-B", "-u", "-c", crate::python_tool::RUNNER].map(str::to_owned)); }
    else if python { args.extend(["python", "-I", "-B", "-u", "-"].map(str::to_owned)); }
    else { args.extend(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command].map(str::to_owned)); }
    let created = execute_program(folder, &docker, &args, 30, cancel.clone(), None)?;
    let state = creation_state(&created);
    if state == Creation::Rejected {
        let hint = match image {
            DATA_IMAGE => "Соберите образ из корня проекта: docker build --platform linux/amd64 -t dd-execution:3 docker/python-data",
            PYTHON_IMAGE => "Загрузите образ: docker pull python:3.12-slim",
            _ => "Проверьте доступность образа .NET SDK.",
        };
        return Err(format!("Песочница не запущена: {}. Проверьте Docker Desktop (Linux engine). {hint}", created.stderr.trim()));
    }
    sandboxes.lock().map_err(|e| e.to_string())?.insert(name.clone());
    let result = if state == Creation::Created {
        let mut start = vec!["start".into(), "-a".into()];
        if python { start.push("-i".into()); }
        start.push(name.clone());
        execute_program_with_input(folder, &docker, &start, timeout, cancel, channel, python.then_some(command))
    } else {
        Ok(created)
    };
    match remove_sandbox(folder, &docker, &name, Instant::now() + Duration::from_secs(8)) {
        Ok(()) => { sandboxes.lock().map_err(|e| e.to_string())?.remove(&name); }
        Err(error) => {
            // Keep the label-checked retry for shutdown. Never repeat a completed operation.
            eprintln!("Не удалось очистить песочницу {name}: {error}");
        }
    }
    result
}

type Jobs = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;
struct JobGuard { jobs: Jobs, id: String }
impl Drop for JobGuard { fn drop(&mut self) { if let Ok(mut jobs) = self.jobs.lock() { jobs.remove(&self.id); } } }
#[tauri::command]
pub async fn code_run(window: WebviewWindow, app: tauri::AppHandle, state: State<'_, CodingRuntime>, shutdown: State<'_, crate::shutdown::Shutdown>, root: String, id: String, command: String, timeout: u64, grant: String, on_output: Channel<TerminalChunk>) -> Result<Execution> {
    main_window(&window)?; let root = root_path(&root)?;
    if id.len() > 80 || id.is_empty() { return Err("Некорректный идентификатор команды".into()); }
    let cancel = Arc::new(AtomicBool::new(false)); let jobs = state.jobs.clone();
    let (ticket,sandbox)={ let mut access=state.access.lock().map_err(|e|e.to_string())?;
        let mut active = jobs.lock().map_err(|e| e.to_string())?;
        shutdown.check_running()?;
        if !active.is_empty() { return Err("Дождитесь завершения текущей команды или остановите её".into()); }
        let ticket=access.consume(&grant,&root,&command,timeout)?;
        let sandbox=if ticket.scope == crate::access::Scope::Sandbox {
            Some(if ticket.shell == crate::access::Shell::Python { root.clone() } else { crate::access::sandbox_path(&app,&root)? })
        } else { None };
        if state.cancelled.lock().map_err(|e| e.to_string())?.remove(&id) { cancel.store(true, Ordering::Relaxed); }
        active.insert(id.clone(), cancel.clone()); (ticket,sandbox) };
    let sandboxes = state.sandboxes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = JobGuard { jobs, id };
        if ticket.operation == "run_python" {
            let request: crate::python_tool::PythonRequest = serde_json::from_str(&command).map_err(|error| error.to_string())?;
            let input = request.payload(&root, &cancel)?;
            let execution = run_sandbox(&root, &input, timeout, cancel, None, ticket.shell, &sandboxes, Some(request.image()))?;
            return crate::python_tool::unpack(&request, execution);
        }
        if let Some(folder) = sandbox {
            run_sandbox(&folder, &command, timeout, cancel, Some(on_output), ticket.shell, &sandboxes, None)
        } else {
            execute_selected_shell(&root, &command, timeout, cancel, Some(on_output), ticket.shell)
        }
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn code_cancel(window: WebviewWindow, state: State<'_, CodingRuntime>, id: String) -> Result<()> {
    main_window(&window)?;
    if id.is_empty() || id.len() > 80 { return Err("Некорректный идентификатор команды".into()); }
    let active = state.jobs.lock().map_err(|e| e.to_string())?;
    if let Some(cancel) = active.get(&id) { cancel.store(true, Ordering::Relaxed); }
    else { let mut cancelled = state.cancelled.lock().map_err(|e| e.to_string())?; if cancelled.len() >= 128 { cancelled.clear(); } cancelled.insert(id); }
    Ok(())
}

#[derive(Serialize)]
pub struct GitOutput { text: String, truncated: bool }
#[derive(Serialize)]
pub struct GitOverview { status: GitOutput, unstaged: GitOutput, staged: GitOutput }
#[tauri::command]
pub async fn code_git(window: WebviewWindow, root: String, path: Option<String>) -> Result<GitOverview> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = root_path(&root)?;
        let path = path.filter(|p| !p.is_empty()).unwrap_or_else(|| ".".into()).replace('\\', "/");
        crate::workspace::checked_path(&root, &path)?;
        let git = |args: &[&str]| -> Result<GitOutput> {
            let args = [
                &["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"][..],
                args, &["--", path.as_str()],
            ].concat().into_iter().map(String::from).collect::<Vec<_>>();
            let result = execute_program(&root, "git", &args, 10, Arc::new(AtomicBool::new(false)), None)?;
            if result.status != "completed" || result.code != Some(0) { return Err(format!("Git: {}", result.stderr.chars().take(800).collect::<String>())); }
            Ok(GitOutput { text: result.stdout, truncated: result.truncated })
        };
        Ok(GitOverview {
            status: git(&["status", "--short", "--branch", "--untracked-files=normal"])?,
            unstaged: git(&["diff", "--no-ext-diff", "--no-textconv", "--no-color"])?,
            staged: git(&["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-color"])?,
        })
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_probe_recognizes_only_the_exact_local_tags() {
        assert!(python_environments("dd-execution:2\npython:latest\n").is_empty());
        assert_eq!(python_environments("dd-execution:3\r\n"), vec!["data"]);
        assert_eq!(python_environments("dd-execution:3\npython:3.12-slim\n"), vec!["standard", "data"]);
    }

    #[test]
    fn creation_rejection_does_not_queue_cleanup_but_timeout_does() {
        let mut result = Execution { code: Some(125), stdout: String::new(), stderr: "daemon offline".into(),
            status: "completed".into(), truncated: false, elapsed_ms: 0, files: Vec::new() };
        assert_eq!(creation_state(&result), Creation::Rejected);
        result.status = "timeout".into();
        assert_eq!(creation_state(&result), Creation::Unknown);
        result.status = "cancelled".into();
        assert_eq!(creation_state(&result), Creation::Unknown);
        result.status = "completed".into();
        result.code = Some(0);
        assert_eq!(creation_state(&result), Creation::Created);
    }
    #[cfg(windows)]
    #[test] fn supports_native_cmd() { let result=execute_selected_shell(&std::env::temp_dir(),"echo CMD_OK & exit /b 7",10,Arc::new(AtomicBool::new(false)),None,crate::access::Shell::Cmd).unwrap(); assert_eq!(result.code,Some(7)); assert!(result.stdout.contains("CMD_OK")); }
    #[test]
    #[ignore = "requires Docker Linux engine and the Microsoft .NET SDK image"]
    fn sandbox_isolates_host_and_cleans_up_after_timeout() {
        let base=std::env::temp_dir().join(format!("aihub-sandbox-test-{}",crate::workspace::unique_id())); std::fs::create_dir_all(base.join("workspace")).unwrap(); std::fs::write(base.join("host-canary.txt"),"host unchanged").unwrap(); let folder=base.join("workspace").canonicalize().unwrap();
        let result=execute_sandbox(&folder,"Set-Content /workspace/proof.txt 'isolated'; if (Test-Path /var/run/docker.sock) { throw 'Docker socket exposed' }; if (Test-Path /host-canary.txt) { throw 'Host file exposed' }; try { [System.IO.File]::WriteAllText('/outside.txt','escape'); throw 'Writable root' } catch [System.UnauthorizedAccessException] { 'WRITE_BLOCKED' }; 'SANDBOX_OK'",30,Arc::new(AtomicBool::new(false)),None,crate::access::Shell::Powershell).unwrap();
        assert_eq!(result.code,Some(0),"{}",result.stderr); assert!(result.stdout.contains("SANDBOX_OK")); assert_eq!(std::fs::read_to_string(base.join("host-canary.txt")).unwrap(),"host unchanged"); assert!(std::fs::read_to_string(folder.join("proof.txt")).unwrap().contains("isolated"));
        let result=execute_sandbox(&folder,"Start-Sleep -Seconds 30",1,Arc::new(AtomicBool::new(false)),None,crate::access::Shell::Powershell).unwrap(); assert_eq!(result.status,"timeout");
        let root=base.canonicalize().unwrap(); assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap())); assert!(root.file_name().unwrap().to_string_lossy().starts_with("aihub-sandbox-test-")); std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "requires Docker Linux engine and the existing python:3.12-slim image"]
    fn python_sandbox_streams_input_and_output_without_workspace_mounts() {
        let script = "from pathlib import Path\nassert not Path('/workspace').exists()\nassert not Path('/var/run/docker.sock').exists()\nPath('/tmp/result.txt').write_text('ok')\nprint('Проверено', sum(range(10)))\n";
        let root = std::env::current_dir().unwrap();
        let run = |code, timeout| execute_sandbox(&root, code, timeout,
            Arc::new(AtomicBool::new(false)), None, crate::access::Shell::Python).unwrap();
        let result = run(script, 20);
        assert_eq!(result.code, Some(0), "{}", result.stderr);
        assert!(result.stdout.contains("Проверено 45"));
        assert_eq!(run("import time\ntime.sleep(30)\n", 2).status, "timeout");
    }
    fn run(command: &str, timeout: u64) -> Execution { execute_shell(&std::env::temp_dir(), command, timeout, Arc::new(AtomicBool::new(false)), None).unwrap() }
    #[test]
    fn captures_unicode_and_failure_exit_code() {
        #[cfg(windows)] let result = run("[Console]::WriteLine('Привет 世界'); [Console]::Error.WriteLine('problem'); exit 7", 10);
        #[cfg(unix)] let result = run("printf 'Привет 世界'; printf 'problem' >&2; exit 7", 10);
        assert_eq!(result.code, Some(7)); assert!(result.stdout.contains("Привет 世界")); assert!(result.stderr.contains("problem")); assert_eq!(result.status, "completed");
    }
    #[test]
    fn times_out_and_kills_nested_processes_without_hanging_pipes() {
        #[cfg(windows)] let result = run("& powershell.exe -NoLogo -NoProfile -NonInteractive -Command 'Start-Sleep -Seconds 15'", 1);
        #[cfg(unix)] let result = run("sh -c 'sleep 15'", 1);
        assert_eq!(result.status, "timeout"); assert!(result.elapsed_ms < 5000);
    }
    #[test]
    fn cancellation_interrupts_a_running_command() {
        let cancel = Arc::new(AtomicBool::new(false)); let flag = cancel.clone();
        let signal = thread::spawn(move || { thread::sleep(Duration::from_millis(250)); flag.store(true, Ordering::Relaxed); });
        #[cfg(windows)] let command = "Start-Sleep -Seconds 15";
        #[cfg(unix)] let command = "sleep 15";
        let result = execute_shell(&std::env::temp_dir(), command, 20, cancel, None).unwrap(); signal.join().unwrap();
        assert_eq!(result.status, "cancelled"); assert!(result.elapsed_ms < 5000);
    }
    #[test]
    fn pre_cancelled_command_does_not_spawn() {
        let result = execute_program(&std::env::temp_dir(), "missing-executable-for-test", &[], 10, Arc::new(AtomicBool::new(true)), None).unwrap(); assert_eq!(result.status, "cancelled"); assert_eq!(result.code, None);
    }
    #[cfg(windows)]
    #[test]
    fn powershell_errors_fail_even_when_followed_by_success_and_stderr_alone_is_not_failure() {
        let result=run("Write-Error 'synthetic failure'; Write-Output 'must not mask the error'",10);
        assert_ne!(result.code,Some(0));assert!(result.stderr.contains("synthetic failure"));
        let warning=run("[Console]::Error.WriteLine('diagnostic only'); Write-Output 'OK'",10);
        assert_eq!(warning.code,Some(0));assert!(warning.stderr.contains("diagnostic only"));assert!(warning.stdout.contains("OK"));
    }
    #[test]
    fn caps_output_while_draining_both_streams() {
        #[cfg(windows)] let result = run("[Console]::Write(('x' * 1100000)); [Console]::Error.Write(('y' * 200000))", 10);
        #[cfg(unix)] let result = run("head -c 1100000 /dev/zero | tr '\\0' x; head -c 200000 /dev/zero >&2", 10);
        assert!(result.truncated); assert!(result.stdout.len() + result.stderr.len() <= MAX_OUTPUT); assert_eq!(result.status, "completed");
    }
}
    #[test]
    #[ignore = "requires Docker Linux engine and the existing dd-execution:3 image"]
    fn structured_python_data_image_exports_xlsx() {
        let request: crate::python_tool::PythonRequest = serde_json::from_value(serde_json::json!({
            "code": "from openpyxl import Workbook\nw = Workbook()\nw.active.append([21, 21, '=SUM(A1:B1)'])\nw.save('output/probe.xlsx')",
            "outputs": ["probe.xlsx"], "environment": "data", "timeout": 25,
        })).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let root = std::env::temp_dir();
        let payload = request.payload(&root, &cancel).unwrap();
        let execution = run_sandbox(&root, &payload, 25, cancel, None, crate::access::Shell::Python,
            &Mutex::new(HashSet::new()), Some(request.image())).unwrap();
        let result = crate::python_tool::unpack(&request, execution).unwrap();
        assert_eq!(result.code, Some(0), "{}", result.stderr);
        assert_eq!(result.files.len(), 1);
        use base64::{engine::general_purpose::STANDARD, Engine};
        assert!(STANDARD.decode(&result.files[0].base64).unwrap().starts_with(b"PK\x03\x04"));
    }

    #[test]
    #[ignore = "requires Docker Linux engine and the existing python:3.12-slim image"]
    fn structured_python_reads_approved_archive_and_returns_artifacts() {
        let directory = std::env::temp_dir().join(format!("aihub-python-{}", crate::workspace::unique_id()));
        std::fs::create_dir(&directory).unwrap();
        let cleanup = || std::fs::remove_dir_all(&directory).unwrap();
        let request: crate::python_tool::PythonRequest = serde_json::from_value(serde_json::json!({
            "code": "import csv, io, json, zipfile\nfrom pathlib import Path\nwith zipfile.ZipFile('input/data.zip') as archive:\n    rows = csv.DictReader(io.StringIO(archive.read('test.csv').decode()))\n    total = sum(int(r['n']) for r in rows)\nprint(total)\nPath('output/result.json').write_text(json.dumps({'total': total}))\nPath('output/reject').symlink_to('/etc/passwd')",
            "inputs": ["data.zip"], "outputs": ["result.json", "reject"], "timeout": 20,
        })).unwrap();
        use base64::{engine::general_purpose::STANDARD, Engine};
        let zip = STANDARD.decode("UEsDBBQAAAAAAAAAIQAIOhq/CAAAAAgAAAAIAAAAdGVzdC5jc3ZuCjIxCjIxClBLAQIUABQAAAAAAAAAIQAIOhq/CAAAAAgAAAAIAAAAAAAAAAAAAACAAQAAAAB0ZXN0LmNzdlBLBQYAAAAAAQABADYAAAAuAAAAAAA=").unwrap();
        std::fs::write(directory.join("data.zip"), zip).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let root = root_path(directory.to_str().unwrap()).unwrap();
        let result = request.payload(&root, &cancel).and_then(|input| {
            run_sandbox(&root, &input, 20, cancel, None, crate::access::Shell::Python, &Mutex::new(HashSet::new()), Some(request.image()))
        }).and_then(|result| crate::python_tool::unpack(&request, result));
        cleanup();
        let result = result.unwrap();
        assert_eq!(result.status, "completed");
        assert_eq!(result.code, Some(1));
        assert_eq!(result.stdout.trim(), "42");
        assert!(result.stderr.contains("reject"));
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.files[0].name, "result.json");
        assert_eq!(STANDARD.decode(&result.files[0].base64).unwrap(), br#"{"total": 42}"#);
    }
