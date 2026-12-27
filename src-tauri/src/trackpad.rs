const PINCH_SCRIPT: &str = include_str!("trackpad.js");

#[derive(Clone, Copy)]
pub(crate) enum PinchPhase {
    Start,
    Change,
    End,
}

pub(crate) fn pinch_script(phase: PinchPhase, scale: f64, x: f64, y: f64) -> Option<String> {
    if ![scale, x, y].iter().all(|value| value.is_finite()) {
        return None;
    }
    let event = match phase {
        PinchPhase::Start => "gesturestart",
        PinchPhase::Change => "gesturechange",
        PinchPhase::End => "gestureend",
    };
    Some(format!(
        "({})({event:?},{scale},{x},{y})",
        PINCH_SCRIPT.trim()
    ))
}

#[cfg(target_os = "ios")]
pub(crate) use ios::observe;

#[cfg(target_os = "ios")]
mod ios {
    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_foundation::{NSError, NSString};
    use objc2_ui_kit::{
        UIEvent, UIEventType, UIGestureRecognizer, UIGestureRecognizerDelegate,
        UIGestureRecognizerState, UIPinchGestureRecognizer, UIView,
    };

    use super::{PinchPhase, pinch_script};

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        struct PinchTarget;

        unsafe impl NSObjectProtocol for PinchTarget {}

        unsafe impl UIGestureRecognizerDelegate for PinchTarget {
            #[unsafe(method(gestureRecognizer:shouldReceiveEvent:))]
            fn should_receive_event(&self, _pinch: &UIGestureRecognizer, event: &UIEvent) -> bool {
                event.r#type() == UIEventType::Transform
            }

            #[unsafe(method(gestureRecognizer:shouldRecognizeSimultaneouslyWithGestureRecognizer:))]
            fn should_recognize_simultaneously(
                &self,
                _pinch: &UIGestureRecognizer,
                _other: &UIGestureRecognizer,
            ) -> bool {
                true
            }
        }

        impl PinchTarget {
            #[unsafe(method(pinched:))]
            fn pinched(&self, pinch: &UIPinchGestureRecognizer) {
                let phase = match pinch.state() {
                    UIGestureRecognizerState::Began => PinchPhase::Start,
                    UIGestureRecognizerState::Changed => PinchPhase::Change,
                    UIGestureRecognizerState::Ended | UIGestureRecognizerState::Cancelled => {
                        PinchPhase::End
                    }
                    _ => return,
                };
                let Some(view) = pinch.view() else {
                    return;
                };
                let point = pinch.locationInView(Some(&view));
                let Some(script) = pinch_script(phase, pinch.scale(), point.x, point.y) else {
                    return;
                };
                let script = NSString::from_str(&script);
                let done: Option<&DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>> = None;
                unsafe {
                    let (): () = msg_send![&*view, evaluateJavaScript: &*script, completionHandler: done];
                }
            }
        }
    );

    pub(crate) fn observe(webview: tauri::webview::PlatformWebview) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
            return;
        };
        let target: Retained<PinchTarget> = unsafe { msg_send![PinchTarget::alloc(mtm), init] };
        let pinch = unsafe {
            UIPinchGestureRecognizer::initWithTarget_action(
                UIPinchGestureRecognizer::alloc(mtm),
                Some(&target),
                Some(sel!(pinched:)),
            )
        };
        pinch.setDelegate(Some(ProtocolObject::from_ref(&*target)));
        view.addGestureRecognizer(&pinch);
        std::mem::forget(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replays_a_pinch_as_the_gesture_events_the_page_handles() {
        for (phase, event) in [
            (PinchPhase::Start, "gesturestart"),
            (PinchPhase::Change, "gesturechange"),
            (PinchPhase::End, "gestureend"),
        ] {
            let script = pinch_script(phase, 1.25, 512.5, 300.0).unwrap();
            assert!(script.starts_with(&format!("({})", PINCH_SCRIPT.trim())));
            assert!(script.ends_with(&format!("(\"{event}\",1.25,512.5,300)")));
        }
    }

    #[test]
    fn drops_a_pinch_without_a_usable_scale_or_point() {
        assert!(pinch_script(PinchPhase::Change, f64::NAN, 1.0, 1.0).is_none());
        assert!(pinch_script(PinchPhase::Change, 1.0, f64::INFINITY, 1.0).is_none());
    }

    #[test]
    fn fuzz_pinch_script() {
        let mut rng = crate::tests::FuzzRng::new(0x5472_6163_6b70_0001);
        let phases = [PinchPhase::Start, PinchPhase::Change, PinchPhase::End];
        let specials = [
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            0.0,
            -0.0,
            -1.0,
            1.0,
            2.5,
            f64::MAX,
        ];
        for _ in 0..400 {
            let phase = *rng.choose(&phases);
            let scale = if rng.next_bool() {
                *rng.choose(&specials)
            } else {
                f64::from_bits(rng.next_u64())
            };
            let x = if rng.next_bool() {
                *rng.choose(&specials)
            } else {
                f64::from_bits(rng.next_u64())
            };
            let y = if rng.next_bool() {
                *rng.choose(&specials)
            } else {
                f64::from_bits(rng.next_u64())
            };
            let out = pinch_script(phase, scale, x, y);
            let finite = scale.is_finite() && x.is_finite() && y.is_finite();
            assert_eq!(out.is_some(), finite);
            if let Some(script) = out {
                assert!(script.starts_with(&format!("({})", PINCH_SCRIPT.trim())));
            }
        }
    }
}
