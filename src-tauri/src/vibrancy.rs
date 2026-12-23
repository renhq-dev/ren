use std::cell::Cell;
use std::ptr::NonNull;

use block2::RcBlock;
use dispatch2::MainThreadBound;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{Bool, NSObjectProtocol, ProtocolObject};
use objc2::{ClassType, DeclaredClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSColor, NSView, NSVisualEffectView, NSWindow, NSWindowOrderingMode,
    NSWorkspace, NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue, NSPoint, NSRect};
use tauri::WebviewWindow;
use tauri::utils::config::WindowEffectsConfig;
use tauri::window::{Effect, EffectState, EffectsBuilder};

use crate::{SHELL_BG_RGB, navigation};

const WASH_ALPHA: f64 = 0.52;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WashState {
    vibrant: bool,
    fullscreen: bool,
}

pub fn wash_rgba(vibrant: bool, fullscreen: bool) -> (f64, f64, f64, f64) {
    let (r, g, b) = SHELL_BG_RGB;
    let a = if !vibrant || fullscreen {
        1.0
    } else {
        WASH_ALPHA
    };
    (r, g, b, a)
}

fn srgb_color(r: f64, g: f64, b: f64, a: f64) -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, a)
}

struct VibrancyWashViewIvars {
    state: Cell<WashState>,
}

define_class!(
  #[unsafe(super(NSView))]
  #[thread_kind = MainThreadOnly]
  #[ivars = VibrancyWashViewIvars]
  struct VibrancyWashView;

  impl VibrancyWashView {
    #[unsafe(method(wantsUpdateLayer))]
    fn wants_update_layer(&self) -> Bool {
      Bool::YES
    }

    #[unsafe(method(updateLayer))]
    fn update_layer(&self) {
      let state = self.ivars().state.get();
      let (r, g, b, a) = wash_rgba(state.vibrant, state.fullscreen);
      if let Some(layer) = self.layer() {
        let color = srgb_color(r, g, b, a).CGColor();
        layer.setBackgroundColor(Some(&color));
      }
    }

    #[unsafe(method(hitTest:))]
    fn hit_test(&self, _point: NSPoint) -> *mut NSView {
      std::ptr::null_mut()
    }
  }
);

impl VibrancyWashView {
    fn new(mtm: MainThreadMarker, frame: NSRect, state: WashState) -> Retained<Self> {
        let this: Allocated<Self> = mtm.alloc();
        let this = this.set_ivars(VibrancyWashViewIvars {
            state: Cell::new(state),
        });
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        view.setWantsLayer(true);
        view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        view
    }

    fn update(&self, f: impl FnOnce(WashState) -> WashState) {
        let prev = self.ivars().state.get();
        let next = f(prev);
        if next != prev {
            self.ivars().state.set(next);
            self.setNeedsDisplay(true);
        }
    }
}

pub fn effects() -> WindowEffectsConfig {
    EffectsBuilder::new()
        .effect(Effect::Sidebar)
        .state(EffectState::FollowsWindowActiveState)
        .build()
}

fn vibrant() -> bool {
    !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceTransparency()
}

pub fn seed_script() -> Option<&'static str> {
    navigation::vibrancy_seed_script(vibrant())
}

fn ns_window(window: &WebviewWindow) -> Option<&NSWindow> {
    let ptr = window.ns_window().ok()? as *const NSWindow;
    unsafe { ptr.as_ref() }
}

fn find_wash(content_view: &NSView) -> Option<Retained<VibrancyWashView>> {
    for subview in content_view.subviews() {
        if let Ok(wash) = subview.downcast::<VibrancyWashView>() {
            return Some(wash);
        }
    }
    None
}

fn update_wash_on_main(window: &WebviewWindow, f: impl FnOnce(WashState) -> WashState) {
    let Some(ns_win) = ns_window(window) else {
        return;
    };
    let Some(content_view) = ns_win.contentView() else {
        return;
    };
    if let Some(wash) = find_wash(&content_view) {
        wash.update(f);
    }
}

pub fn install(window: &WebviewWindow, fullscreen: bool) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let Some(ns_win) = ns_window(window) else {
        return;
    };
    let (r, g, b) = SHELL_BG_RGB;
    let backing = srgb_color(r, g, b, 1.0);
    ns_win.setOpaque(true);
    ns_win.setBackgroundColor(Some(&backing));
    let Some(content_view) = ns_win.contentView() else {
        return;
    };
    let is_vibrant = vibrant();
    if let Some(wash) = find_wash(&content_view) {
        wash.update(|_| WashState {
            vibrant: is_vibrant,
            fullscreen,
        });
        return;
    }
    let state = WashState {
        vibrant: is_vibrant,
        fullscreen,
    };
    let wash = VibrancyWashView::new(mtm, content_view.bounds(), state);
    let effect_view = content_view
        .subviews()
        .into_iter()
        .find(|view| view.isKindOfClass(NSVisualEffectView::class()));
    if let Some(effect_view) = effect_view {
        content_view.addSubview_positioned_relativeTo(
            &wash,
            NSWindowOrderingMode::Above,
            Some(&effect_view),
        );
    } else {
        content_view.addSubview_positioned_relativeTo(&wash, NSWindowOrderingMode::Below, None);
    }
    wash.setNeedsDisplay(true);
}

pub fn sync_wash(window: &WebviewWindow, fullscreen: bool) {
    let is_vibrant = vibrant();
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        update_wash_on_main(&win, |_| WashState {
            vibrant: is_vibrant,
            fullscreen,
        });
    });
}

pub fn sync(window: &WebviewWindow) {
    let is_vibrant = vibrant();
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        update_wash_on_main(&win, |_| WashState {
            vibrant: is_vibrant,
            fullscreen,
        });
    });
    let _ = window.eval(navigation::vibrancy_script(is_vibrant));
}

struct Registration {
    center: Retained<NSNotificationCenter>,
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Drop for Registration {
    fn drop(&mut self) {
        unsafe { self.center.removeObserver(self.token.as_ref()) };
    }
}

pub struct TransparencyObserver {
    _registration: MainThreadBound<Registration>,
}

pub fn observe(window: WebviewWindow, mtm: MainThreadMarker) -> TransparencyObserver {
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    let block = RcBlock::new(move |_: NonNull<NSNotification>| sync(&window));
    let token = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification),
            None,
            Some(&NSOperationQueue::mainQueue()),
            &block,
        )
    };
    TransparencyObserver {
        _registration: MainThreadBound::new(Registration { center, token }, mtm),
    }
}

#[cfg(test)]
mod tests {
    use super::wash_rgba;

    #[test]
    fn wash_is_translucent_only_when_vibrant_and_windowed() {
        assert_eq!(
            wash_rgba(true, false),
            (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0, 0.52)
        );
        assert_eq!(
            wash_rgba(true, true),
            (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0, 1.0)
        );
        assert_eq!(
            wash_rgba(false, false),
            (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0, 1.0)
        );
        assert_eq!(
            wash_rgba(false, true),
            (13.0 / 255.0, 17.0 / 255.0, 22.0 / 255.0, 1.0)
        );
    }
}
