use crate::workspace::{main_window, Result};
use tauri::{Manager, WebviewWindow};

#[cfg(windows)]
mod windows {
    use super::*;
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::{
            CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        },
    };

    fn failure() -> String {
        format!("Windows Credential Manager: ошибка {}", unsafe { GetLastError() })
    }

    pub fn read(target: &[u16]) -> Result<Option<String>> {
        unsafe {
            let mut credential = std::ptr::null_mut();
            if CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND { Ok(None) } else { Err(failure()) };
            }
            let info = &*credential;
            let result = if info.CredentialBlob.is_null() || info.CredentialBlobSize > 2560 {
                Err("Некорректная запись Windows Credential Manager".into())
            } else {
                let bytes = std::slice::from_raw_parts_mut(info.CredentialBlob, info.CredentialBlobSize as usize);
                let key = String::from_utf8(bytes.to_vec()).map(Some).map_err(|_| "Некорректная запись Windows Credential Manager".into());
                bytes.fill(0);
                key
            };
            CredFree(credential.cast());
            result
        }
    }

    pub fn write(target: &mut [u16], key: Option<String>) -> Result<()> {
        unsafe {
            let Some(key) = key else {
                if CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) != 0 || GetLastError() == ERROR_NOT_FOUND { return Ok(()); }
                return Err(failure());
            };
            let mut bytes = key.into_bytes();
            if bytes.is_empty() || bytes.len() > 2560 {
                bytes.fill(0);
                return Err("API-ключ должен занимать от 1 до 2560 байт".into());
            }
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC, TargetName: target.as_mut_ptr(), CredentialBlob: bytes.as_mut_ptr(),
                CredentialBlobSize: bytes.len() as u32, Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            let result = if CredWriteW(&credential, 0) == 0 { Err(failure()) } else { Ok(()) };
            bytes.fill(0);
            result
        }
    }
}

fn target(window: &WebviewWindow, connection: &str) -> Result<Vec<u16>> {
    main_window(window)?;
    if connection.is_empty() || connection.len() > 4096 || connection.chars().any(char::is_control) {
        return Err("Некорректный идентификатор подключения".into());
    }
    Ok(format!("{}/connections/v1/{connection}", window.config().identifier).encode_utf16().chain([0]).collect())
}

#[tauri::command]
pub fn credential_read(window: WebviewWindow, connection: String) -> Result<Option<String>> {
    #[cfg(windows)]
    return windows::read(&target(&window, &connection)?);
    #[cfg(not(windows))]
    target(&window, &connection)?;
    #[cfg(not(windows))]
    Err("Системное хранилище ключей требует Windows".into())
}

#[tauri::command]
pub fn credential_write(window: WebviewWindow, connection: String, key: Option<String>) -> Result<()> {
    #[cfg(windows)]
    return windows::write(&mut target(&window, &connection)?, key);
    #[cfg(not(windows))]
    drop(key);
    #[cfg(not(windows))]
    target(&window, &connection)?;
    #[cfg(not(windows))]
    Err("Системное хранилище ключей требует Windows".into())
}
