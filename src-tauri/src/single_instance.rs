use std::{
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
    thread,
    time::Duration,
};
use windows_sys::{
    core::BOOL,
    Win32::{
        Foundation::{HWND, LPARAM, WAIT_ABANDONED, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
        UI::WindowsAndMessaging::{
            AllowSetForegroundWindow, EnumWindows, FlashWindow, GetPropW, GetWindowThreadProcessId,
            IsIconic, IsWindowVisible, PostMessageW, RegisterWindowMessageW, SetForegroundWindow,
            SetPropW,
        },
    },
};

pub struct InstanceGuard(OwnedHandle);

impl Drop for InstanceGuard {
    fn drop(&mut self) {
        // The guard stays on the main thread, which owns the mutex.
        unsafe { ReleaseMutex(self.0.as_raw_handle()) };
    }
}

pub fn acquire(identifier: &str) -> io::Result<Option<InstanceGuard>> {
    let name = wide(&format!(r"Local\{identifier}.runtime"));
    let raw = unsafe { CreateMutexW(null(), 0, name.as_ptr()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mutex = unsafe { OwnedHandle::from_raw_handle(raw) };
    match unsafe { WaitForSingleObject(raw, 0) } {
        WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(Some(InstanceGuard(mutex))),
        WAIT_TIMEOUT => {
            drop(mutex);
            activate_existing(identifier);
            Ok(None)
        }
        _ => Err(io::Error::last_os_error()),
    }
}

pub fn mark_window(hwnd: HWND, identifier: &str) -> io::Result<()> {
    let property = window_property(identifier);
    // Store a non-null marker, with no allocation attached to the window.
    if unsafe { SetPropW(hwnd, property.as_ptr(), std::ptr::without_provenance_mut(1)) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn activate_existing(identifier: &str) -> bool {
    struct WindowSearch {
        property: *const u16,
        window: HWND,
    }

    unsafe extern "system" fn find_marked_window(hwnd: HWND, parameter: LPARAM) -> BOOL {
        // EnumWindows calls back synchronously while the search and property are alive.
        let search = unsafe { &mut *(parameter as *mut WindowSearch) };
        if unsafe { GetPropW(hwnd, search.property) }.is_null() {
            return 1;
        }
        search.window = hwnd;
        0
    }

    let property = window_property(identifier);
    let Ok(message) = activation_message(identifier) else { return false };
    let mut search = WindowSearch {
        property: property.as_ptr(),
        window: null_mut(),
    };
    unsafe {
        EnumWindows(
            Some(find_marked_window),
            &mut search as *mut WindowSearch as LPARAM,
        )
    };
    let hwnd = search.window;
    if hwnd.is_null() {
        return false;
    }

    unsafe {
        let mut process_id = 0;
        GetWindowThreadProcessId(hwnd, &mut process_id);
        if process_id == 0 { return false; }
        AllowSetForegroundWindow(process_id);
        // The primary must show the window through Tauri so its visibility state stays in sync.
        if PostMessageW(hwnd, message, 0, 0) == 0 { return false; }
        for _ in 0..20 {
            if GetPropW(hwnd, property.as_ptr()).is_null() {
                return false;
            }
            if IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 {
                if SetForegroundWindow(hwnd) == 0 {
                    FlashWindow(hwnd, 1);
                }
                return true;
            }
            thread::sleep(Duration::from_millis(25));
        }
    }
    false
}

pub(crate) fn activation_message(identifier: &str) -> io::Result<u32> {
    let name = wide(&format!("{identifier}.activate-main-window"));
    let message = unsafe { RegisterWindowMessageW(name.as_ptr()) };
    if message == 0 { Err(io::Error::last_os_error()) } else { Ok(message) }
}

fn window_property(identifier: &str) -> Vec<u16> {
    wide(&format!("{identifier}.main-runtime-window"))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
