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
        let duration_ms = duration_secs.max(0.0) * 1000.0;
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
        Some(format!(
            "({})({inset},{duration},{ease:?})",
            KEYBOARD_SCRIPT.trim()
        ))
    }
}

#[cfg(target_os = "ios")]
pub(crate) fn observe(webview: tauri::webview::PlatformWebview) {
    use std::ptr::NonNull;

    use block2::{DynBlock, RcBlock};
    use objc2::Message;
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{
        NSError, NSNotification, NSNotificationCenter, NSNumber, NSOperationQueue, NSString,
        NSValue,
    };
    use objc2_ui_kit::{
        NSValueUIGeometryExtensions, UICoordinateSpace, UIKeyboardAnimationCurveUserInfoKey,
        UIKeyboardAnimationDurationUserInfoKey, UIKeyboardDidChangeFrameNotification,
        UIKeyboardDidHideNotification, UIKeyboardDidShowNotification,
        UIKeyboardFrameEndUserInfoKey, UIKeyboardWillChangeFrameNotification,
        UIKeyboardWillHideNotification, UIKeyboardWillShowNotification, UIView,
    };

    let Some(view) = (unsafe { webview.inner().cast::<UIView>().as_ref() }) else {
        return;
    };
    let view: Retained<UIView> = view.retain();
    let center = NSNotificationCenter::defaultCenter();
    let ours = [unsafe { UIKeyboardWillChangeFrameNotification }, unsafe {
        UIKeyboardWillHideNotification
    }];
    for name in [
        unsafe { UIKeyboardWillChangeFrameNotification },
        unsafe { UIKeyboardDidChangeFrameNotification },
        unsafe { UIKeyboardWillShowNotification },
        unsafe { UIKeyboardDidShowNotification },
        unsafe { UIKeyboardWillHideNotification },
        unsafe { UIKeyboardDidHideNotification },
    ] {
        unsafe { center.removeObserver_name_object(&view, Some(name), None) };
    }

    let target = view;
    let observer = KeyboardObserver::default();
    let block = RcBlock::new(move |note: NonNull<NSNotification>| {
        let note = unsafe { note.as_ref() };
        let Some(info) = note.userInfo() else {
            return;
        };
        let number = |key: &NSString| {
            info.objectForKey(key)
                .and_then(|value| value.downcast::<NSNumber>().ok())
        };
        let duration = number(unsafe { UIKeyboardAnimationDurationUserInfoKey })
            .map_or(0.0, |n| n.doubleValue());
        let curve = number(unsafe { UIKeyboardAnimationCurveUserInfoKey })
            .map_or(7, |n| n.integerValue() as i64);
        let hiding = &*note.name() == unsafe { UIKeyboardWillHideNotification };
        let frame = if hiding {
            None
        } else {
            info.objectForKey(unsafe { UIKeyboardFrameEndUserInfoKey })
                .and_then(|value| value.downcast::<NSValue>().ok())
                .and_then(|value| {
                    let space = target.window()?.screen().coordinateSpace();
                    let rect = target
                        .convertRect_fromCoordinateSpace(unsafe { value.CGRectValue() }, &space);
                    Some(KeyboardFrame {
                        x: rect.origin.x,
                        y: rect.origin.y,
                        width: rect.size.width,
                        height: rect.size.height,
                    })
                })
        };
        let size = target.bounds().size;
        let inset = keyboard_inset(size.width, size.height, frame);
        let Some(script) = observer.script(inset, duration, curve) else {
            return;
        };
        let script = NSString::from_str(&script);
        let done: Option<&DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>> = None;
        unsafe {
            let (): () =
                objc2::msg_send![&*target, evaluateJavaScript: &*script, completionHandler: done];
        }
    });
    let queue = NSOperationQueue::mainQueue();
    for name in ours {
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

#[cfg(test)]
mod tests {
    use super::*;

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
