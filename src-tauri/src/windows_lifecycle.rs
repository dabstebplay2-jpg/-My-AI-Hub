use std::io;
use tauri::AppHandle;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::WM_NCDESTROY},
};

struct Subscription {
    app: AppHandle,
    activate: u32,
}

const SUBCLASS: usize = 1;

pub fn register(hwnd: HWND, app: AppHandle) -> io::Result<()> {
    let activate = crate::single_instance::activation_message(&app.config().identifier)?;
    // Setup and destruction both run on the thread that owns the HWND.
    let data = Box::into_raw(Box::new(Subscription {app, activate}));
    if unsafe { SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS, data as usize) } == 0 {
        let error = io::Error::last_os_error();
        unsafe {
            drop(Box::from_raw(data));
        }
        return Err(error);
    }
    Ok(())
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, id: usize, data: usize) -> LRESULT {
    let subscription = unsafe { &*(data as *const Subscription) };
    if message == subscription.activate {
        crate::background::show_main(&subscription.app);
        return 0;
    }
    if message == WM_NCDESTROY {
        unsafe {
            RemoveWindowSubclass(hwnd, Some(window_proc), id);
            drop(Box::from_raw(data as *mut Subscription));
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
