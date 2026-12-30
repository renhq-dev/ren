const KEYBOARD_EASE: &str = "cubic-bezier(0.25, 0.8, 0.3, 1)";

pub(crate) fn curve_easing(curve: i64) -> &'static str {
    match curve {
        0 => "cubic-bezier(0.42, 0, 0.58, 1)",
        1 => "cubic-bezier(0.42, 0, 1, 1)",
        2 => "cubic-bezier(0, 0, 0.58, 1)",
        3 => "linear",
        _ => KEYBOARD_EASE,
    }
}

const KEYBOARD_SCRIPT: &str = include_str!("keyboard.js");

pub(crate) struct KeyboardFrame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub(crate) fn keyboard_inset(
    view_width: f64,
    view_height: f64,
    frame: Option<KeyboardFrame>,
) -> f64 {
    let Some(frame) = frame else {
        return 0.0;
    };
    let finite = [
        view_width,
        view_height,
        frame.x,
        frame.y,
        frame.width,
        frame.height,
    ]
    .iter()
    .all(|value| value.is_finite());
    if !finite
        || view_width <= 0.0
        || view_height <= 0.0
        || frame.width <= 0.0
        || frame.height <= 0.0
    {
        return 0.0;
    }
    let shared_width = (frame.x + frame.width).min(view_width) - frame.x.max(0.0);
    let bottom = frame.y + frame.height;
    if shared_width <= 0.0 || bottom <= 0.0 || bottom < view_height - 1.0 {
        return 0.0;
    }
    (view_height - frame.y).clamp(0.0, view_height)
}

const MAX_JS_SAFE_INT: f64 = 9_007_199_254_740_991.0;

#[derive(Default)]
struct KeyboardObserver {
    spring: std::cell::RefCell<Option<String>>,
    last: std::cell::Cell<Option<(i64, i64, i64)>>,
}

impl KeyboardObserver {
    #[expect(clippy::cast_possible_truncation)]
    fn script(&self, inset: f64, duration_secs: f64, curve: i64) -> Option<String> {
        let inset = if inset.is_finite() {
            inset.clamp(0.0, MAX_JS_SAFE_INT).round() as i64
        } else {
            0
        };
        let duration_ms = if duration_secs > 0.001 {
            duration_secs * 1000.0
        } else {
            0.0
        };
        let duration = if duration_secs.is_finite() && duration_ms.is_finite() {
            duration_ms.min(MAX_JS_SAFE_INT).round() as i64
        } else {
            0
        };
        let event = Some((inset, duration, curve));
        if self.last.replace(event) == event {
            return None;
        }
        let ease = curve_easing(curve);
        let spring = self.spring.borrow();
        let extra = spring
            .as_ref()
            .filter(|_| duration > 0)
            .map_or_else(String::new, |value| format!(",{value}"));
        Some(format!(
            "({})({inset},{duration},{ease:?}{extra})",
            KEYBOARD_SCRIPT.trim()
        ))
    }
}

fn rotation_glitch(
    begin: f64,
    end: f64,
    height: f64,
    duration: f64,
    previous: f64,
    focused: impl FnOnce() -> bool,
) -> bool {
    duration <= 0.001
        && (end > height * 0.72 || (begin < 1.0 && end < 1.0 && previous > 40.0 && focused()))
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Drag {
    Waiting,
    Armed,
    Tracking(f64),
    Finishing {
        last: f64,
        deadline: std::time::Instant,
    },
}

#[derive(Debug, PartialEq)]
enum Sample {
    Hold,
    Send(f64),
    Close,
}

impl Drag {
    fn transition(self, committed: f64, inset: f64) -> Option<Self> {
        match self {
            Self::Tracking(last) if inset == 0.0 => Some(Self::Finishing {
                last,
                deadline: std::time::Instant::now() + std::time::Duration::from_millis(500),
            }),
            Self::Finishing { .. } if inset == 0.0 => Some(self),
            Self::Tracking(_) if (inset - committed).abs() < 0.5 => Some(self),
            _ => None,
        }
    }

    fn sample(
        &mut self,
        committed: f64,
        live: f64,
        settled: bool,
        focused: impl FnOnce() -> bool,
    ) -> Sample {
        match *self {
            Self::Waiting | Self::Armed => {
                if !settled || committed <= 40.0 {
                    return Sample::Hold;
                }
                if live <= 40.0 {
                    return if *self == Self::Armed || !focused() {
                        Sample::Close
                    } else {
                        Sample::Hold
                    };
                }
                if (live - committed).abs() < 0.5 {
                    *self = Self::Armed;
                }
                if *self == Self::Waiting || live >= committed - 0.5 {
                    return Sample::Hold;
                }
                *self = Self::Tracking(live);
            }
            Self::Tracking(_) if live >= committed - 0.5 => {
                *self = Self::Armed;
                return Sample::Send(committed.round());
            }
            Self::Finishing { .. } if settled && live <= 40.0 => return Sample::Close,
            Self::Tracking(ref mut last) | Self::Finishing { ref mut last, .. } => {
                if (*last - live).abs() < 0.01 {
                    return Sample::Hold;
                }
                *last = live;
            }
        }
        Sample::Send(live)
    }
}

impl KeyboardObserver {
    fn publish(&self, previous: Drag, inset: f64, duration: f64, curve: i64) -> Option<String> {
        if matches!(previous, Drag::Tracking(_) | Drag::Finishing { .. }) {
            self.last.set(None);
        }
        self.script(inset, duration, curve)
    }
}

#[cfg(target_os = "ios")]
pub(crate) use ios::{focus_composer, observe};

#[cfg(target_os = "ios")]
mod ios {
    use super::{
        Drag, KEYBOARD_SCRIPT, KeyboardFrame, KeyboardObserver, Sample, keyboard_inset,
        rotation_glitch,
    };
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol};
    use objc2::{DefinedClass, MainThreadOnly, Message, define_class, msg_send, sel};
    use objc2_foundation::{
        NSError, NSNotification, NSNotificationCenter, NSNumber, NSOperationQueue, NSRunLoop,
        NSRunLoopCommonModes, NSString, NSValue,
    };
    use objc2_quartz_core::{CADisplayLink, CASpringAnimation};
    use objc2_ui_kit::{
        NSValueUIGeometryExtensions, UICoordinateSpace, UIKeyboardAnimationCurveUserInfoKey,
        UIKeyboardAnimationDurationUserInfoKey, UIKeyboardDidHideNotification,
        UIKeyboardFrameBeginUserInfoKey, UIKeyboardFrameEndUserInfoKey,
        UIKeyboardWillChangeFrameNotification, UIKeyboardWillHideNotification,
        UIKeyboardWillShowNotification, UIScrollView, UIScrollViewKeyboardDismissMode, UIView,
        UIViewAnimationOptions,
    };
    use std::{cell::Cell, ptr::NonNull, time::Instant};

    fn configure_scroll_views(view: &UIView) {
        if let Some(scroll) = view.downcast_ref::<UIScrollView>() {
            scroll.setKeyboardDismissMode(UIScrollViewKeyboardDismissMode::Interactive);
        }
        for child in view.subviews().to_vec() {
            configure_scroll_views(&child);
        }
    }

    fn focused_descendant(view: &UIView) -> bool {
        view.subviews()
            .to_vec()
            .iter()
            .any(|child| child.isFirstResponder() || focused_descendant(child))
    }

    fn send(view: &UIView, script: &str) {
        let script = NSString::from_str(script);
        let done: Option<&DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>> = None;
        unsafe {
            let (): () = msg_send![view, evaluateJavaScript: &*script, completionHandler: done];
        }
    }

    pub(crate) fn focus_composer(webview: tauri::webview::PlatformWebview) {
        let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
            return;
        };
        if !view.isFirstResponder() && !focused_descendant(view) {
            view.becomeFirstResponder();
        }
        send(
            view,
            "document.querySelector('[data-composer-input]')?.focus({preventScroll:true})",
        );
    }

    fn probe_spring(view: &UIView, duration: f64) -> Option<String> {
        let dummy = view.retain();
        let move_probe = RcBlock::new(move || {
            let mut center = dummy.center();
            center.x = 1.0 - center.x;
            dummy.setCenter(center);
        });
        let layer = view.layer();
        layer.removeAllAnimations();
        UIView::animateWithDuration_delay_options_animations_completion(
            duration,
            0.0,
            UIViewAnimationOptions::empty(),
            &move_probe,
            None,
            view.mtm(),
        );
        let animation = unsafe { layer.animationForKey(&NSString::from_str("position")) };
        layer.removeAllAnimations();
        let animation = animation?;
        if !animation.respondsToSelector(sel!(stiffness)) {
            return None;
        }
        let spring = animation.downcast_ref::<CASpringAnimation>()?;
        Some(serde_json::json!({
            "mass":spring.mass(), "stiffness":spring.stiffness(), "damping":spring.damping(), "settlingDuration":spring.settlingDuration()
        }).to_string())
    }

    struct State {
        view: Retained<UIView>,
        probe: Retained<UIView>,
        dummy: Retained<UIView>,
        observer: KeyboardObserver,
        inset: Cell<f64>,
        drag: Cell<Drag>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = State]
        struct KeyboardTarget;

        unsafe impl NSObjectProtocol for KeyboardTarget {}

        impl KeyboardTarget {
            #[unsafe(method(tick:))]
            fn tick(&self, link: &CADisplayLink) {
                self.ivars().sample(link);
            }
        }
    );

    impl State {
        fn publish(&self, inset: f64, duration: f64, curve: i64) {
            self.inset.set(inset);
            let previous = self.drag.replace(Drag::Waiting);
            if duration > 0.001
                && let Some(spring) = probe_spring(&self.dummy, duration)
            {
                self.observer.spring.replace(Some(spring));
            }
            if let Some(script) = self.observer.publish(previous, inset, duration, curve) {
                send(&self.view, &script);
            }
        }

        fn finish(&self, link: &CADisplayLink) {
            self.publish(0.0, 0.0, 7);
            link.setPaused(true);
        }

        fn sample(&self, link: &CADisplayLink) {
            let mut drag = self.drag.get();
            if let Drag::Finishing { deadline, .. } = drag
                && Instant::now() >= deadline
            {
                self.finish(link);
                return;
            }
            let layer = self.probe.layer();
            let Some(presentation) = (unsafe { layer.presentationLayer() }) else {
                return;
            };
            let top = presentation.frame().origin.y;
            let settled = (top - layer.frame().origin.y).abs() < 0.5;
            let committed = self.inset.get();
            let live = (self.view.frame().origin.y + self.view.frame().size.height - top).max(0.0);
            let action = drag.sample(committed, live, settled, || focused_descendant(&self.view));
            self.drag.set(drag);
            match action {
                Sample::Hold => {}
                Sample::Close => self.finish(link),
                Sample::Send(value) => send(
                    &self.view,
                    &format!("({})({value})", KEYBOARD_SCRIPT.trim()),
                ),
            }
        }

        fn notify(&self, note: &NSNotification, link: &CADisplayLink) {
            let name = note.name();
            if &*name == unsafe { UIKeyboardDidHideNotification } {
                if let Some(next) = self.drag.get().transition(self.inset.get(), 0.0) {
                    self.drag.set(next);
                } else if self.inset.get() == 0.0 {
                    link.setPaused(true);
                }
                return;
            }
            let Some(info) = note.userInfo() else { return };
            let number = |key: &NSString| {
                info.objectForKey(key)
                    .and_then(|value| value.downcast::<NSNumber>().ok())
            };
            let duration = number(unsafe { UIKeyboardAnimationDurationUserInfoKey })
                .map_or(0.0, |n| n.doubleValue());
            let curve = number(unsafe { UIKeyboardAnimationCurveUserInfoKey })
                .map_or(7, |n| n.integerValue() as i64);
            let size = self.view.bounds().size;
            let measure = |key: &NSString| {
                let frame = info
                    .objectForKey(key)
                    .and_then(|value| value.downcast::<NSValue>().ok())
                    .and_then(|value| {
                        let space = self.view.window()?.screen().coordinateSpace();
                        let rect = self.view.convertRect_fromCoordinateSpace(
                            unsafe { value.CGRectValue() },
                            &space,
                        );
                        Some(KeyboardFrame {
                            x: rect.origin.x,
                            y: rect.origin.y,
                            width: rect.size.width,
                            height: rect.size.height,
                        })
                    });
                keyboard_inset(size.width, size.height, frame)
            };
            let inset = if &*name == unsafe { UIKeyboardWillHideNotification } {
                0.0
            } else {
                measure(unsafe { UIKeyboardFrameEndUserInfoKey })
            };
            if &*name == unsafe { UIKeyboardWillShowNotification } {
                configure_scroll_views(&self.view);
                if inset > 0.0 {
                    link.setPaused(false);
                }
                return;
            }
            if let Some(next) = self.drag.get().transition(self.inset.get(), inset) {
                self.drag.set(next);
                return;
            }
            if rotation_glitch(
                measure(unsafe { UIKeyboardFrameBeginUserInfoKey }),
                inset,
                size.height,
                duration,
                self.inset.get(),
                || focused_descendant(&self.view),
            ) {
                return;
            }
            link.setPaused(inset == 0.0);
            self.publish(inset, duration, curve);
        }
    }

    pub(crate) fn observe(webview: tauri::webview::PlatformWebview) {
        let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
            return;
        };
        let Some(parent) = view.superview() else {
            return;
        };
        let mtm = view.mtm();
        configure_scroll_views(view);
        let guide = parent.keyboardLayoutGuide();
        if guide.respondsToSelector(sel!(setKeyboardDismissPadding:)) {
            guide.setKeyboardDismissPadding(112.0);
        }
        let probe = UIView::new(mtm);
        probe.setHidden(true);
        probe.setTranslatesAutoresizingMaskIntoConstraints(false);
        parent.addSubview(&probe);
        probe
            .topAnchor()
            .constraintEqualToAnchor(&guide.topAnchor())
            .setActive(true);
        probe
            .leadingAnchor()
            .constraintEqualToAnchor(&parent.leadingAnchor())
            .setActive(true);
        probe
            .widthAnchor()
            .constraintEqualToConstant(1.0)
            .setActive(true);
        probe
            .heightAnchor()
            .constraintEqualToConstant(1.0)
            .setActive(true);
        let dummy = UIView::new(mtm);
        dummy.setHidden(true);
        parent.addSubview(&dummy);
        let state = State {
            view: view.retain(),
            probe,
            dummy,
            observer: KeyboardObserver::default(),
            inset: Cell::new(0.0),
            drag: Cell::new(Drag::Waiting),
        };
        let allocated = KeyboardTarget::alloc(mtm).set_ivars(state);
        let target: Retained<KeyboardTarget> = unsafe { msg_send![super(allocated), init] };
        let link = unsafe { CADisplayLink::displayLinkWithTarget_selector(&target, sel!(tick:)) };
        link.setPaused(true);
        let modes = unsafe { NSRunLoopCommonModes };
        unsafe { link.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), modes) };
        let block = RcBlock::new(move |note: NonNull<NSNotification>| {
            target.ivars().notify(unsafe { note.as_ref() }, &link);
        });
        let center = NSNotificationCenter::defaultCenter();
        let queue = NSOperationQueue::mainQueue();
        for name in [
            unsafe { UIKeyboardWillChangeFrameNotification },
            unsafe { UIKeyboardWillHideNotification },
            unsafe { UIKeyboardWillShowNotification },
            unsafe { UIKeyboardDidHideNotification },
        ] {
            let token = unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    None,
                    Some(&queue),
                    &block,
                )
            };
            std::mem::forget(token);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_through_cancel_and_early_hide_notifications() {
        let tracking = Drag::Tracking(231.);
        assert_eq!(tracking.transition(301., 301.), Some(tracking));
        assert_eq!(tracking.transition(301., 328.), None);
        let finishing = tracking.transition(301., 0.).unwrap();
        assert!(matches!(finishing, Drag::Finishing { .. }));
        assert_eq!(finishing.transition(301., 0.), Some(finishing));
        assert_eq!(finishing.transition(301., 301.), None);
        assert_eq!(Drag::Waiting.transition(301., 0.), None);
    }

    #[test]
    fn arms_only_at_the_open_height_and_never_tracks_a_closed_guide() {
        let mut drag = Drag::Waiting;
        assert_eq!(drag.sample(328., 34., true, || true), Sample::Hold);
        assert_eq!(drag.sample(328., 34., true, || false), Sample::Close);
        assert_eq!(drag.sample(328., 301., true, || true), Sample::Hold);
        assert_eq!(drag.sample(328., 328., false, || true), Sample::Hold);
        assert_eq!(drag, Drag::Waiting);
        assert_eq!(drag.sample(328., 328., true, || true), Sample::Hold);
        assert_eq!(drag, Drag::Armed);
        assert_eq!(drag.sample(328., 34., true, || true), Sample::Close);
    }

    #[test]
    fn cancels_at_the_rounded_web_inset_and_deduplicates_fling_samples() {
        let mut drag = Drag::Armed;
        assert_eq!(drag.sample(327.6, 200., true, || true), Sample::Send(200.));
        assert_eq!(
            drag.sample(327.6, 327.1, false, || true),
            Sample::Send(328.)
        );
        assert_eq!(drag, Drag::Armed);
        let mut finishing = Drag::Tracking(120.).transition(328., 0.).unwrap();
        assert_eq!(finishing.sample(328., 120., false, || true), Sample::Hold);
        assert_eq!(finishing.sample(328., 0., false, || true), Sample::Send(0.));
        assert_eq!(finishing.sample(328., 0., false, || true), Sample::Hold);
        assert_eq!(finishing.sample(328., 0., true, || true), Sample::Close);
    }

    #[test]
    fn publishes_identical_reopens_when_leaving_a_drag() {
        let observer = KeyboardObserver::default();
        let tracking = Drag::Tracking(100.);
        for previous in [
            Drag::Waiting,
            tracking,
            tracking.transition(328., 0.).unwrap(),
        ] {
            assert!(observer.publish(previous, 328., 0.383, 7).is_some());
            assert!(observer.publish(Drag::Armed, 328., 0.383, 7).is_none());
        }
    }

    #[test]
    fn filters_only_instant_rotation_artifacts() {
        assert!(rotation_glitch(0., 0., 402., 0.001, 328., || true));
        assert!(!rotation_glitch(0., 0., 402., 0., 328., || false));
        assert!(!rotation_glitch(328., 0., 402., 0., 328., || true));
        assert!(!rotation_glitch(0., 0., 402., 0.25, 328., || true));
        assert!(!rotation_glitch(0., 0., 402., 0., 40., || true));
        assert!(rotation_glitch(0., 487., 402., 0., 0., || false));
        assert!(!rotation_glitch(0., 487., 402., 0.25, 0., || false));
        assert!(!rotation_glitch(0., 301., 874., 0., 328., || true));
    }

    #[test]
    fn reuses_spring_only_for_animated_revisions() {
        let observer = KeyboardObserver::default();
        observer.spring.replace(Some(r#"{"mass":1}"#.into()));
        for inset in [301., 328.] {
            assert!(
                observer
                    .script(inset, 0.3, 7)
                    .unwrap()
                    .ends_with(r#",{"mass":1})"#)
            );
        }
        assert_eq!(
            observer.script(301., 0.001, 7).unwrap(),
            keyboard_script(301., 0., 7)
        );
    }

    fn keyboard_script(inset: f64, duration: f64, curve: i64) -> String {
        KeyboardObserver::default()
            .script(inset, duration, curve)
            .unwrap()
    }

    #[test]
    fn maps_named_curves_and_falls_back_to_the_keyboard_ease() {
        assert_eq!(curve_easing(0), "cubic-bezier(0.42, 0, 0.58, 1)");
        assert_eq!(curve_easing(1), "cubic-bezier(0.42, 0, 1, 1)");
        assert_eq!(curve_easing(2), "cubic-bezier(0, 0, 0.58, 1)");
        assert_eq!(curve_easing(3), "linear");
        assert_eq!(curve_easing(7), KEYBOARD_EASE);
        assert_eq!(curve_easing(-1), KEYBOARD_EASE);
    }

    fn frame(x: f64, y: f64, width: f64, height: f64) -> KeyboardFrame {
        KeyboardFrame {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn measures_how_far_a_docked_keyboard_covers_the_view() {
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 546.0, 402.0, 328.0))),
            328.0
        );
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 546.4, 402.0, 327.6))),
            327.6
        );
        assert_eq!(
            keyboard_inset(1032.0, 1376.0, Some(frame(0.0, 973.0, 1032.0, 403.0))),
            403.0
        );
        assert_eq!(
            keyboard_inset(1024.0, 1024.0, Some(frame(0.0, 955.0, 1024.0, 69.0))),
            69.0
        );
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 546.0, 402.0, 327.5))),
            328.0
        );
    }

    #[test]
    fn ignores_keyboards_beside_the_view() {
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(600.0, 720.0, 420.0, 180.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(700.0, 720.0, 420.0, 180.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(-420.0, 720.0, 420.0, 180.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(-500.0, 720.0, 420.0, 180.0))),
            0.0
        );
    }

    #[test]
    fn counts_a_keyboard_that_reaches_partly_under_the_view() {
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(-432.0, 720.0, 1032.0, 180.0))),
            180.0
        );
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(560.0, 720.0, 472.0, 180.0))),
            180.0
        );
        assert_eq!(
            keyboard_inset(600.0, 900.0, Some(frame(-432.0, 700.0, 1032.0, 320.0))),
            200.0
        );
    }

    #[test]
    fn ignores_hidden_floating_and_offscreen_keyboards() {
        assert_eq!(keyboard_inset(402.0, 874.0, None), 0.0);
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 874.0, 402.0, 326.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(1024.0, 1024.0, Some(frame(300.0, 400.0, 320.0, 300.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 546.0, 0.0, 328.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, 546.0, 402.0, 0.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(0.0, 874.0, Some(frame(0.0, 546.0, 402.0, 328.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(402.0, 0.0, Some(frame(0.0, 546.0, 402.0, 328.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(402.0, f64::NAN, Some(frame(0.0, 546.0, 402.0, 328.0))),
            0.0
        );
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(f64::NAN, 546.0, 402.0, 328.0))),
            0.0
        );
    }

    #[test]
    fn never_reports_more_than_the_view() {
        assert_eq!(
            keyboard_inset(402.0, 874.0, Some(frame(0.0, -100.0, 402.0, 974.0))),
            874.0
        );
    }

    #[test]
    fn hands_the_shared_script_the_inset_duration_and_ease() {
        let script = keyboard_script(294.4, 0.25, 7);
        assert!(script.starts_with(&format!("({})", KEYBOARD_SCRIPT.trim())));
        assert!(script.ends_with(&format!("(294,250,\"{KEYBOARD_EASE}\")")));
    }

    #[test]
    fn suppresses_only_consecutive_identical_keyboard_events() {
        let observer = KeyboardObserver::default();
        assert!(observer.script(0.0, 0.25, 7).is_some());
        assert!(observer.script(0.0, 0.25, 7).is_none());
        assert!(observer.script(0.0, 0.3, 7).is_some());
        assert!(observer.script(0.0, 0.3, 8).is_some());
        assert!(observer.script(328.0, 0.3, 8).is_some());
        assert!(observer.script(328.2, 0.3, 8).is_none());
        assert!(observer.script(0.0, 0.3, 8).is_some());
    }

    #[test]
    fn writes_a_closed_keyboard_and_clamps_bad_numbers() {
        assert!(keyboard_script(0.0, 0.25, 7).ends_with(&format!("(0,250,\"{KEYBOARD_EASE}\")")));
        assert!(
            keyboard_script(f64::NAN, f64::INFINITY, 0)
                .ends_with("(0,0,\"cubic-bezier(0.42, 0, 0.58, 1)\")")
        );
        assert!(keyboard_script(-20.0, -1.0, 3).ends_with("(0,0,\"linear\")"));
        assert!(
            keyboard_script(f64::MAX, f64::MAX, 3).ends_with("(9007199254740991,0,\"linear\")")
        );
        assert_eq!(
            keyboard_inset(402.0, 0.5, Some(frame(0.0, -10.0, 402.0, 10.0))),
            0.0
        );
    }

    #[test]
    fn fuzz_keyboard_inset_and_script() {
        let mut rng = crate::tests::FuzzRng::new(0x4b65_7962_6f61_0001);
        let specials = [
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            0.0,
            -0.0,
            0.5,
            1.0,
            -10.0,
            402.0,
            874.0,
            1e306,
            f64::MAX,
            f64::MIN,
            f64::MIN_POSITIVE,
        ];
        let next_f64 = |rng: &mut crate::tests::FuzzRng| -> f64 {
            match rng.next_usize(3) {
                0 => *rng.choose(&specials),
                1 => f64::from_bits(rng.next_u64()),
                _ => {
                    let raw = f64::from(u16::try_from(rng.next_usize(4000)).unwrap());
                    raw - 1000.0
                }
            }
        };

        for _ in 0..500 {
            let vw = next_f64(&mut rng);
            let vh = next_f64(&mut rng);
            let kb = if rng.next_usize(8) == 0 {
                None
            } else {
                Some(frame(
                    next_f64(&mut rng),
                    next_f64(&mut rng),
                    next_f64(&mut rng),
                    next_f64(&mut rng),
                ))
            };
            let inset = keyboard_inset(vw, vh, kb);
            assert!(inset.is_finite());
            assert!(inset >= 0.0);
            if vh.is_finite() && vh > 0.0 {
                assert!(inset <= vh);
            } else {
                assert_eq!(inset, 0.0);
            }

            let dur = next_f64(&mut rng);
            let curve = i64::from_le_bytes(rng.next_u64().to_le_bytes());
            let script = keyboard_script(inset, dur, curve);
            assert!(script.starts_with(&format!("({})(", KEYBOARD_SCRIPT.trim())));
            assert!(script.ends_with(&format!(",\"{}\")", curve_easing(curve))));
            let suffix = &script[KEYBOARD_SCRIPT.trim().len() + 3..];
            let mut parts = suffix.split(',');
            let parsed_inset: i64 = parts.next().unwrap().parse().unwrap();
            let parsed_dur: i64 = parts.next().unwrap().parse().unwrap();
            assert!((0..=9_007_199_254_740_991).contains(&parsed_inset));
            assert!((0..=9_007_199_254_740_991).contains(&parsed_dur));
        }
    }
}
