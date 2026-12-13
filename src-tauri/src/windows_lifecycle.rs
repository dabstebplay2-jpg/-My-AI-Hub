use std::io;
use tauri::{AppHandle, Emitter};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::Power::{HPOWERNOTIFY, RegisterSuspendResumeNotification, UnregisterSuspendResumeNotification},
    UI::{Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{DEVICE_NOTIFY_WINDOW_HANDLE, PBT_APMRESUMEAUTOMATIC, WM_NCDESTROY, WM_POWERBROADCAST}},
};

struct Subscription {
    app: AppHandle,
    handle: HPOWERNOTIFY,
    activate: u32,
}

const SUBCLASS: usize = 1;

pub fn register(hwnd: HWND, app: AppHandle) -> io::Result<()> {
    let activate = crate::single_instance::activation_message(&app.config().identifier)?;
    // Setup and destruction both run on the thread that owns the HWND.
    let handle = unsafe { RegisterSuspendResumeNotification(hwnd, DEVICE_NOTIFY_WINDOW_HANDLE) };
    if handle == 0 {
        eprintln!("Could not register Windows resume notifications: {}", io::Error::last_os_error());
    }
    let data = Box::into_raw(Box::new(Subscription {app, handle, activate}));
    if unsafe { SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS, data as usize) } == 0 {
        let error = io::Error::last_os_error();
        unsafe {
            if handle != 0 { UnregisterSuspendResumeNotification(handle); }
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
    if message == WM_POWERBROADCAST && wparam == PBT_APMRESUMEAUTOMATIC as usize {
        let _ = subscription.app.emit_to("main", "runtime-resumed", ());
    }
    if message == WM_NCDESTROY {
        unsafe {
            RemoveWindowSubclass(hwnd, Some(window_proc), id);
            let subscription = Box::from_raw(data as *mut Subscription);
            if subscription.handle != 0 { UnregisterSuspendResumeNotification(subscription.handle); }
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}
