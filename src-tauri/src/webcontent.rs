use std::mem::MaybeUninit;

use objc2::runtime::{Bool, NSObject, NSObjectProtocol};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::NSWindow;
use tauri::webview::PlatformWebview;

pub(crate) struct WebContent<'a> {
    view: &'a NSObject,
    window: &'a NSWindow,
}

impl<'a> WebContent<'a> {
    pub(crate) fn new(platform: &'a PlatformWebview) -> Option<Self> {
        MainThreadMarker::new()?;
        let view = unsafe { platform.inner().cast::<NSObject>().as_ref() }?;
        let window = unsafe { platform.ns_window().cast::<NSWindow>().as_ref() }?;
        (view.respondsToSelector(sel!(_webProcessIdentifier))
            && view.respondsToSelector(sel!(_killWebContentProcessAndResetState)))
        .then_some(Self { view, window })
    }

    pub(crate) fn idle_footprint(&self) -> Option<(i32, u64)> {
        let loading: Bool = unsafe { msg_send![self.view, isLoading] };
        if loading.as_bool() || self.window.isKeyWindow() || self.window.attachedSheet().is_some() {
            return None;
        }
        let pid: i32 = unsafe { msg_send![self.view, _webProcessIdentifier] };
        if pid <= 0 {
            return None;
        }
        let mut info = MaybeUninit::<libc::rusage_info_v4>::uninit();
        let result =
            unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, info.as_mut_ptr().cast()) };
        if result != 0 {
            return None;
        }
        Some((pid, unsafe { info.assume_init() }.ri_phys_footprint))
    }

    pub(crate) fn reset(&self) {
        unsafe { msg_send![self.view, _killWebContentProcessAndResetState] }
    }
}
