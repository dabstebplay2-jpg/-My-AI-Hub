//! File effects for a trusted, disposable real-model fixture on Windows.
use crate::workspace::Result;

const MAX_FILE: usize = 128 * 1024;
const MAX_ENTRIES: usize = 256;

pub(crate) fn file_name(name: &str) -> Result<&str> {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved_port = ["COM", "LPT"].into_iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(suffix, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
        })
    });
    if name.is_empty() || name.len() > 200 || name.ends_with([' ', '.'])
        || name.contains(['/', '\\', ':', '<', '>', '|', '*', '?', '"'])
        || name.chars().any(char::is_control)
        || matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || reserved_port
    {
        return Err("Sandbox requires a plain file name under its root".into());
    }
    Ok(name)
}

#[cfg(windows)]
mod windows {
    use super::*;
    use std::{
        fs::{self, File, Metadata, OpenOptions},
        io::{Read, Seek, SeekFrom, Write},
        os::windows::{ffi::OsStrExt, fs::{MetadataExt, OpenOptionsExt}, io::AsRawHandle},
        path::{Component, Path, PathBuf, Prefix},
        sync::Mutex,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, GetDriveTypeW, GetFileInformationByHandle,
    };

    fn is_reparse(metadata: &Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    fn pin_directories(path: &Path) -> Result<Vec<File>> {
        if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
            || !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir)) {
            return Err("Sandbox root requires a local drive path".into());
        }
        let folders: Vec<_> = path.ancestors().filter(|part| part.is_absolute()).collect();
        let drive = folders.last().ok_or("Missing sandbox drive")?;
        let drive_wide: Vec<_> = drive.as_os_str().encode_wide().chain([0]).collect();
        // DRIVE_FIXED. Reject mapped network drives as well as UNC paths.
        if unsafe { GetDriveTypeW(drive_wide.as_ptr()) } != 3 {
            return Err("Sandbox root requires a fixed local drive".into());
        }
        folders.into_iter().rev().map(|directory| {
            // Hold each ancestor without sharing write/delete. The next pathname
            // lookup cannot cross an ancestor replaced with a junction.
            let handle = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
                .open(directory).map_err(|error| error.to_string())?;
            let metadata = handle.metadata().map_err(|error| error.to_string())?;
            if !metadata.is_dir() || is_reparse(&metadata) {
                return Err("Sandbox rejects directory reparse points".into());
            }
            Ok(handle)
        }).collect()
    }

    fn regular_file(file: &File) -> Result<()> {
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        let mut information = BY_HANDLE_FILE_INFORMATION::default();
        if !metadata.is_file() || is_reparse(&metadata)
            || unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } == 0
            || information.nNumberOfLinks != 1
        {
            return Err("Sandbox requires a regular file without links or reparse points".into());
        }
        Ok(())
    }

    pub(crate) fn read_python_input(root: &Path, relative: &Path, limit: u64) -> Result<Vec<u8>> {
        let root = root.to_str().ok_or("Рабочий путь должен быть Unicode")?;
        let root = Path::new(root.strip_prefix(r"\\?\").unwrap_or(root));
        let path = root.join(relative);
        let _parents = pin_directories(path.parent().ok_or("Не найдена папка входного файла")?)?;
        let file = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
            .open(&path).map_err(|error| format!("Не удалось открыть {}: {error}", relative.display()))?;
        regular_file(&file)?;
        if file.metadata().map_err(|error| error.to_string())?.len() > limit {
            return Err("Входные файлы Python превышают общий лимит 8 МиБ".into());
        }
        let mut bytes = Vec::new();
        file.take(limit + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
        if bytes.len() as u64 > limit { return Err("Входные файлы Python превышают общий лимит 8 МиБ".into()); }
        Ok(bytes)
    }

    pub struct RealModelFiles {
        root: PathBuf,
        _directories: Vec<File>,
        create: Mutex<Option<String>>,
    }

    impl RealModelFiles {
        pub fn create_fixture(allow_create: Option<String>) -> Result<Self> {
            if let Some(name) = &allow_create { file_name(name)?; }
            let parent = std::env::temp_dir();
            let _ancestors = pin_directories(&parent)?;
            let root = parent.join(format!("aihub-real-model-{}", crate::workspace::unique_id()));
            fs::create_dir(&root).map_err(|error| error.to_string())?;
            Self::pin(&root, allow_create)
        }

        fn pin(root: &Path, allow_create: Option<String>) -> Result<Self> {
            if let Some(name) = &allow_create { file_name(name)?; }
            let directories = pin_directories(root)?;
            let canonical = root.canonicalize().map_err(|error| error.to_string())?;
            Ok(Self { root: canonical, _directories: directories, create: Mutex::new(allow_create) })
        }

        pub fn root(&self) -> &Path { &self.root }

        pub fn may_create(&self) -> Result<bool> {
            Ok(self.create.lock().map_err(|error| error.to_string())?.is_some())
        }

        pub fn list(&self, path: &str) -> Result<Vec<String>> {
            if path != "." { return Err("Sandbox listing is limited to the fixture root".into()); }
            let mut names = Vec::new();
            for entry in fs::read_dir(&self.root).map_err(|error| error.to_string())?.take(MAX_ENTRIES + 1) {
                let entry = entry.map_err(|error| error.to_string())?;
                let metadata = entry.metadata().map_err(|error| error.to_string())?;
                if let Some(name) = entry.file_name().to_str().filter(|name| file_name(name).is_ok()) {
                    if metadata.is_file() && !is_reparse(&metadata) { names.push(name.to_owned()); }
                }
            }
            if names.len() > MAX_ENTRIES { return Err("Too many sandbox files".into()); }
            names.sort_unstable();
            Ok(names)
        }

        pub fn read(&self, name: &str) -> Result<String> {
            let file = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.root.join(file_name(name)?)).map_err(|error| error.to_string())?;
            regular_file(&file)?;
            let mut bytes = Vec::new();
            file.take(MAX_FILE as u64 + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
            if bytes.len() > MAX_FILE { return Err("Sandbox file exceeds the read limit".into()); }
            String::from_utf8(bytes).map_err(|_| "Sandbox file is not UTF-8".into())
        }

        pub fn create(&self, name: &str, content: &str) -> Result<usize> {
            let name = file_name(name)?;
            if content.len() > MAX_FILE || content.contains('\0') {
                return Err("Sandbox write requires bounded UTF-8 text without NUL".into());
            }
            let mut grant = self.create.lock().map_err(|error| error.to_string())?;
            if grant.as_deref() != Some(name) { return Err("Sandbox has no create grant for this file".into()); }
            grant.take();
            drop(grant);
            let mut file = OpenOptions::new().read(true).write(true).share_mode(0)
                .create_new(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.root.join(name)).map_err(|error| error.to_string())?;
            regular_file(&file)?;
            file.write_all(content.as_bytes()).map_err(|error| error.to_string())?;
            file.sync_all().map_err(|error| error.to_string())?;
            file.seek(SeekFrom::Start(0)).map_err(|error| error.to_string())?;
            let mut actual = Vec::new();
            file.read_to_end(&mut actual).map_err(|error| error.to_string())?;
            if actual != content.as_bytes() { return Err("Sandbox could not verify the new file".into()); }
            Ok(actual.len())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{os::windows::process::CommandExt, process::Command};

        struct Fixture(PathBuf);
        impl Fixture {
            fn new() -> Self {
                let path = std::env::temp_dir().join(format!("aihub-isolation-test-{}", crate::workspace::unique_id()));
                fs::create_dir(&path).unwrap();
                Self(path)
            }
        }
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        #[test]
        fn sandbox_reads_only_regular_fixture_files_and_refuses_external_paths() {
            let fixture = Fixture::new();
            let root = fixture.0.join("root");
            fs::create_dir(&root).unwrap();
            fs::write(root.join("inside.txt"), "данные").unwrap();
            let outside = fixture.0.join("outside.txt");
            fs::write(&outside, "unchanged").unwrap();
            fs::hard_link(&outside, root.join("alias.txt")).unwrap();
            let sandbox = RealModelFiles::pin(&root, Some("result.txt".into())).unwrap();
            assert_eq!(sandbox.read("inside.txt").unwrap(), "данные");
            assert!(sandbox.list(".").unwrap().contains(&"inside.txt".to_owned()));
            for path in ["../outside.txt", r"..\outside.txt", r"C:\Windows\test.txt",
                r"\\localhost\share\test.txt", r"\\?\C:\file.txt", r"\\.\NUL", "NUL.txt",
                "inside.txt:secret", "alias.txt", outside.to_str().unwrap()] {
                assert!(sandbox.read(path).is_err(), "{path}");
                assert!(sandbox.create(path, "unexpected").is_err(), "{path}");
            }
            assert!(sandbox.list("..").is_err());
            assert!(sandbox.may_create().unwrap());
            assert_eq!(fs::read_to_string(outside).unwrap(), "unchanged");
            assert!(!root.join("result.txt").exists());
        }

        #[test]
        fn sandbox_rejects_junctions_as_files_or_roots() {
            let fixture = Fixture::new();
            let root = fixture.0.join("root");
            let external = fixture.0.join("external");
            let junction = root.join("junction");
            fs::create_dir(&root).unwrap();
            fs::create_dir(&external).unwrap();
            fs::write(external.join("canary.txt"), "unchanged").unwrap();
            let output = Command::new("cmd.exe").args(["/C", "mklink", "/J"])
                .arg(&junction).arg(&external).creation_flags(0x08000000).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            let sandbox = RealModelFiles::pin(&root, Some("junction".into())).unwrap();
            assert!(RealModelFiles::pin(&junction, None).is_err());
            assert!(sandbox.read("junction").is_err());
            assert!(sandbox.read(r"junction\canary.txt").is_err());
            assert!(sandbox.create("junction", "unexpected").is_err());
            assert!(!sandbox.list(".").unwrap().contains(&"junction".to_owned()));
            assert_eq!(fs::read_to_string(external.join("canary.txt")).unwrap(), "unchanged");
            fs::remove_dir(junction).unwrap();
        }

        #[test]
        fn sandbox_requires_one_create_grant_and_never_overwrites() {
            let fixture = Fixture::new();
            let sandbox = RealModelFiles::pin(&fixture.0, Some("allowed.txt".into())).unwrap();
            assert!(sandbox.create("other.txt", "denied").is_err());
            assert!(!fixture.0.join("other.txt").exists());
            assert_eq!(sandbox.create("allowed.txt", "готово").unwrap(), "готово".len());
            assert!(sandbox.create("allowed.txt", "second").is_err());
            assert_eq!(sandbox.read("allowed.txt").unwrap(), "готово");
            let next = RealModelFiles::pin(&fixture.0, Some("allowed.txt".into())).unwrap();
            assert!(next.create("allowed.txt", "overwrite").is_err());
            assert!(!next.may_create().unwrap());
            assert_eq!(next.read("allowed.txt").unwrap(), "готово");
            let read_only = RealModelFiles::pin(&fixture.0, None).unwrap();
            assert!(read_only.create("new.txt", "denied").is_err());
            assert!(!fixture.0.join("new.txt").exists());
        }

        #[test]
        fn sandbox_pins_the_root_and_only_one_concurrent_create_consumes_the_grant() {
            let sandbox = RealModelFiles::create_fixture(Some("result.txt".into())).unwrap();
            let fixture = Fixture(sandbox.root().to_path_buf());
            assert!(fs::rename(&fixture.0, fixture.0.with_extension("moved")).is_err());
            let (first, second) = std::thread::scope(|threads| {
                let first = threads.spawn(|| sandbox.create("result.txt", "first"));
                let second = threads.spawn(|| sandbox.create("result.txt", "second"));
                (first.join().unwrap(), second.join().unwrap())
            });
            assert_ne!(first.is_ok(), second.is_ok());
            assert_eq!(sandbox.read("result.txt").unwrap(), if first.is_ok() { "first" } else { "second" });
            drop(sandbox);
            assert!(fixture.0.is_dir());
        }
    }
}

#[cfg(windows)]
pub use windows::RealModelFiles;
#[cfg(windows)]
pub(crate) use windows::read_python_input;
