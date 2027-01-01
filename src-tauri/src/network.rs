use std::collections::BTreeSet;
use std::time::{Duration, Instant};

const COALESCE_DELAY: Duration = Duration::from_millis(400);
const MAX_COALESCE_DELAY: Duration = Duration::from_millis(1_500);

const AF_INET: u8 = 2;
const AF_INET6: u8 = 30;
const SOCKADDR_IN_ADDR_END: usize = 8;
const SOCKADDR_IN6_LEN: usize = 28;

fn sockaddr_fingerprint(raw: &[u8]) -> Option<Vec<u8>> {
    if raw.len() < 2 {
        return None;
    }
    match raw[1] {
        AF_INET if raw.len() >= SOCKADDR_IN_ADDR_END => Some(raw[1..SOCKADDR_IN_ADDR_END].to_vec()),
        AF_INET6 if raw.len() >= SOCKADDR_IN6_LEN => {
            let mut out = Vec::with_capacity(23);
            out.push(AF_INET6);
            out.extend_from_slice(&raw[2..4]);
            out.extend_from_slice(&raw[8..28]);
            Some(out)
        }
        _ => None,
    }
}

#[derive(Clone, Default, PartialEq, Eq)]
struct PathSnapshot {
    satisfied: bool,
    flags: [bool; 4],
    interfaces: BTreeSet<(u32, i32)>,
    gateways: BTreeSet<Vec<u8>>,
}

#[derive(Default)]
struct NetworkMonitorState {
    last_path: Option<PathSnapshot>,
    pending: Option<Instant>,
    limit: Option<Instant>,
}

impl NetworkMonitorState {
    fn observe(&mut self, path: PathSnapshot, now: Instant) -> Option<Instant> {
        if !path.satisfied {
            self.last_path = Some(path);
            self.pending = None;
            self.limit = None;
            return None;
        }
        if self.last_path.as_ref() == Some(&path) {
            return None;
        }
        self.last_path.replace(path)?;
        let limit = *self.limit.get_or_insert(now + MAX_COALESCE_DELAY);
        let deadline = (now + COALESCE_DELAY).min(limit);
        self.pending = Some(deadline);
        Some(deadline)
    }

    fn take_ready(&mut self, deadline: Instant) -> bool {
        if self.pending != Some(deadline) {
            return false;
        }
        self.pending = None;
        self.limit = None;
        true
    }
}

#[cfg(target_os = "ios")]
#[allow(unsafe_code)]
mod ios {
    use std::cell::RefCell;
    use std::collections::BTreeSet;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use block2::{DynBlock, RcBlock, StackBlock};
    use dispatch2::{DispatchQueue, DispatchQueueAttr, DispatchRetained, DispatchTime};
    use objc2::runtime::Bool;

    use super::{
        AF_INET, AF_INET6, NetworkMonitorState, PathSnapshot, SOCKADDR_IN_ADDR_END,
        SOCKADDR_IN6_LEN, sockaddr_fingerprint,
    };

    #[repr(C)]
    struct NwPathMonitor {
        _private: [u8; 0],
    }

    #[repr(C)]
    struct NwPath {
        _private: [u8; 0],
    }

    #[repr(C)]
    struct NwInterface {
        _private: [u8; 0],
    }

    #[repr(C)]
    struct NwEndpoint {
        _private: [u8; 0],
    }

    #[link(name = "Network", kind = "framework")]
    unsafe extern "C" {
        fn nw_path_monitor_create() -> *mut NwPathMonitor;
        fn nw_path_monitor_set_update_handler(
            monitor: *mut NwPathMonitor,
            handler: &DynBlock<dyn Fn(*mut c_void)>,
        );
        fn nw_path_monitor_set_queue(monitor: *mut NwPathMonitor, queue: *const DispatchQueue);
        fn nw_path_monitor_start(monitor: *mut NwPathMonitor);
        fn nw_path_monitor_cancel(monitor: *mut NwPathMonitor);
        fn nw_release(obj: *mut c_void);

        fn nw_path_get_status(path: *mut NwPath) -> i32;
        fn nw_path_is_expensive(path: *mut NwPath) -> bool;
        fn nw_path_is_constrained(path: *mut NwPath) -> bool;
        fn nw_path_has_ipv4(path: *mut NwPath) -> bool;
        fn nw_path_has_ipv6(path: *mut NwPath) -> bool;
        fn nw_path_enumerate_interfaces(
            path: *mut NwPath,
            handler: &DynBlock<dyn Fn(*mut c_void) -> Bool + '_>,
        );
        fn nw_path_enumerate_gateways(
            path: *mut NwPath,
            handler: &DynBlock<dyn Fn(*mut c_void) -> Bool + '_>,
        );
        fn nw_interface_get_type(interface: *mut NwInterface) -> i32;
        fn nw_interface_get_index(interface: *mut NwInterface) -> u32;
        fn nw_endpoint_get_address(endpoint: *mut NwEndpoint) -> *const u8;
    }

    pub struct NetworkMonitor {
        monitor: NonNull<NwPathMonitor>,
        _queue: DispatchRetained<DispatchQueue>,
        shared: Arc<Mutex<Option<NetworkMonitorState>>>,
    }

    unsafe impl Send for NetworkMonitor {}
    unsafe impl Sync for NetworkMonitor {}

    impl Drop for NetworkMonitor {
        fn drop(&mut self) {
            *crate::lock_unpoisoned(&self.shared) = None;
            let monitor = self.monitor.as_ptr();
            unsafe { nw_path_monitor_cancel(monitor) };
            unsafe { nw_release(monitor.cast()) };
        }
    }

    fn read_sockaddr_bytes(addr: *const u8) -> Option<Vec<u8>> {
        if addr.is_null() {
            return None;
        }
        let header = unsafe { std::slice::from_raw_parts(addr, 2) };
        let len = usize::from(header[0]);
        let required = match header[1] {
            AF_INET if len >= SOCKADDR_IN_ADDR_END => SOCKADDR_IN_ADDR_END,
            AF_INET6 if len >= SOCKADDR_IN6_LEN => SOCKADDR_IN6_LEN,
            _ => return None,
        };
        let slice = unsafe { std::slice::from_raw_parts(addr, required) };
        sockaddr_fingerprint(slice)
    }

    fn snapshot_path(path: *mut NwPath) -> PathSnapshot {
        const SATISFIED: i32 = 1;
        if unsafe { nw_path_get_status(path) } != SATISFIED {
            return PathSnapshot::default();
        }

        let interfaces = RefCell::new(BTreeSet::new());
        let enum_interfaces = StackBlock::new(|interface: *mut c_void| -> Bool {
            let interface = interface.cast::<NwInterface>();
            if !interface.is_null() {
                let index = unsafe { nw_interface_get_index(interface) };
                let kind = unsafe { nw_interface_get_type(interface) };
                let kind = if (1..=4).contains(&kind) { kind } else { 0 };
                interfaces.borrow_mut().insert((index, kind));
            }
            Bool::YES
        });
        unsafe { nw_path_enumerate_interfaces(path, &enum_interfaces) };

        let gateways = RefCell::new(BTreeSet::new());
        let enum_gateways = StackBlock::new(|endpoint: *mut c_void| -> Bool {
            let endpoint = endpoint.cast::<NwEndpoint>();
            if !endpoint.is_null() {
                let addr = unsafe { nw_endpoint_get_address(endpoint) };
                if let Some(bytes) = read_sockaddr_bytes(addr) {
                    gateways.borrow_mut().insert(bytes);
                }
            }
            Bool::YES
        });
        unsafe { nw_path_enumerate_gateways(path, &enum_gateways) };

        PathSnapshot {
            satisfied: true,
            flags: [
                unsafe { nw_path_is_expensive(path) },
                unsafe { nw_path_is_constrained(path) },
                unsafe { nw_path_has_ipv4(path) },
                unsafe { nw_path_has_ipv6(path) },
            ],
            interfaces: interfaces.into_inner(),
            gateways: gateways.into_inner(),
        }
    }

    pub fn observe(on_wake: impl Fn() + Send + Sync + 'static) -> Option<NetworkMonitor> {
        let monitor = NonNull::new(unsafe { nw_path_monitor_create() })?;
        let queue = DispatchQueue::new("dev.renhq.ren.network-monitor", DispatchQueueAttr::SERIAL);
        let shared = Arc::new(Mutex::new(Some(NetworkMonitorState::default())));
        let on_wake: Arc<dyn Fn() + Send + Sync> = Arc::new(on_wake);

        let handler_shared = shared.clone();
        let handler_queue = queue.clone();
        let handler = RcBlock::new(move |path: *mut c_void| {
            let path = path.cast::<NwPath>();
            if path.is_null() {
                return;
            }
            let snapshot = snapshot_path(path);
            let now = Instant::now();
            let Some(deadline) = crate::lock_unpoisoned(&handler_shared)
                .as_mut()
                .and_then(|state| state.observe(snapshot, now))
            else {
                return;
            };
            let Ok(when) = DispatchTime::try_from(deadline.saturating_duration_since(now)) else {
                return;
            };
            let wake_shared = handler_shared.clone();
            let wake_cb = on_wake.clone();
            let _ = handler_queue.after(when, move || {
                if crate::lock_unpoisoned(&wake_shared)
                    .as_mut()
                    .is_some_and(|state| state.take_ready(deadline))
                {
                    wake_cb();
                }
            });
        });

        let raw_monitor = monitor.as_ptr();
        unsafe { nw_path_monitor_set_update_handler(raw_monitor, &handler) };
        let queue_ptr = DispatchRetained::as_ptr(&queue).as_ptr();
        unsafe { nw_path_monitor_set_queue(raw_monitor, queue_ptr) };
        unsafe { nw_path_monitor_start(raw_monitor) };

        Some(NetworkMonitor {
            monitor,
            _queue: queue,
            shared,
        })
    }
}

#[cfg(target_os = "ios")]
pub use ios::observe;

#[cfg(test)]
mod tests {
    use super::*;

    fn connected(index: u32) -> PathSnapshot {
        PathSnapshot {
            satisfied: true,
            interfaces: BTreeSet::from([(index, 1)]),
            ..PathSnapshot::default()
        }
    }

    #[test]
    fn ignores_launch_and_identical_paths_but_wakes_on_handoffs_and_reconnects() {
        let now = Instant::now();
        let mut state = NetworkMonitorState::default();
        let mut path = connected(5);
        assert_eq!(state.observe(path.clone(), now), None);
        assert_eq!(state.observe(path.clone(), now), None);
        path.interfaces.insert((6, 0));
        let first = state.observe(path.clone(), now).unwrap();
        assert_eq!(first, now + COALESCE_DELAY);
        assert_eq!(state.observe(path.clone(), now), None);
        assert!(state.take_ready(first));
        assert!(!state.take_ready(first));

        path.flags[0] = true;
        assert!(state.observe(path.clone(), now).is_some());
        path.gateways.insert(vec![AF_INET, 0, 0, 10, 0, 0, 1]);
        assert!(state.observe(path.clone(), now).is_some());
        assert_eq!(state.observe(PathSnapshot::default(), now), None);
        assert!(state.observe(path, now).is_some());
    }

    #[test]
    fn coalesces_changes_and_cancels_on_path_loss() {
        let now = Instant::now();
        let mut state = NetworkMonitorState::default();
        state.observe(PathSnapshot::default(), now);
        let first = state.observe(connected(1), now).unwrap();
        let second = state
            .observe(connected(2), now + Duration::from_millis(100))
            .unwrap();
        assert!(!state.take_ready(first));
        assert_eq!(
            state.observe(PathSnapshot::default(), now + Duration::from_millis(200)),
            None
        );
        assert!(!state.take_ready(second));
    }

    #[test]
    fn continuous_changes_cannot_postpone_wake_past_the_limit() {
        let now = Instant::now();
        let mut state = NetworkMonitorState::default();
        state.observe(PathSnapshot::default(), now);
        for step in 0..8 {
            state.observe(
                connected(step),
                now + Duration::from_millis(u64::from(step) * 250),
            );
        }
        assert!(state.take_ready(now + MAX_COALESCE_DELAY));
        let later = now + Duration::from_secs(2);
        assert_eq!(
            state.observe(connected(8), later),
            Some(later + COALESCE_DELAY)
        );
    }

    #[test]
    fn fuzz_network_monitor_state_machine() {
        let mut rng = crate::tests::FuzzRng::new(0x4e65_7477_6f72_0002);
        let mut state = NetworkMonitorState::default();
        let mut now = Instant::now();
        let mut pending = None;
        let mut path = connected(1);
        assert_eq!(state.observe(path.clone(), now), None);
        for _ in 0..500 {
            now += Duration::from_millis(u64::from(rng.next_u8()) + 1);
            if let Some(deadline) = pending
                && now >= deadline
            {
                assert!(state.take_ready(deadline));
                assert!(!state.take_ready(deadline));
                pending = None;
            }
            let next = match rng.next_usize(5) {
                0 => PathSnapshot::default(),
                1 => path.clone(),
                _ => connected(u32::from(rng.next_u8())),
            };
            let scheduled = state.observe(next.clone(), now);
            assert_eq!(scheduled.is_some(), next.satisfied && next != path);
            if !next.satisfied || scheduled.is_some() {
                if let Some(old) = pending
                    && scheduled != Some(old)
                {
                    assert!(!state.take_ready(old));
                }
                pending = scheduled;
            }
            path = next;
        }
    }

    #[test]
    fn sockaddr_fingerprint_reads_only_initialized_ipv4_and_ipv6_fields() {
        let mut ipv4_a = [0u8; 16];
        ipv4_a[0] = 16;
        ipv4_a[1] = AF_INET;
        ipv4_a[4..8].copy_from_slice(&[192, 168, 1, 1]);
        let mut ipv4_b = ipv4_a;
        ipv4_b[8..16].copy_from_slice(&[0xaa; 8]);
        assert_eq!(sockaddr_fingerprint(&ipv4_a), sockaddr_fingerprint(&ipv4_b));
        assert_eq!(
            sockaddr_fingerprint(&ipv4_a),
            Some(vec![AF_INET, 0, 0, 192, 168, 1, 1])
        );

        let mut ipv6 = [0u8; 28];
        ipv6[0] = 28;
        ipv6[1] = AF_INET6;
        ipv6[4..8].copy_from_slice(&[0x11, 0x22, 0x33, 0x44]);
        ipv6[8..24].copy_from_slice(&[0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        ipv6[24..28].copy_from_slice(&[5, 0, 0, 0]);
        let mut ipv6_diff_flow = ipv6;
        ipv6_diff_flow[4..8].copy_from_slice(&[0, 0, 0, 0]);
        assert_eq!(
            sockaddr_fingerprint(&ipv6),
            sockaddr_fingerprint(&ipv6_diff_flow)
        );
        assert_eq!(sockaddr_fingerprint(&ipv6).unwrap().len(), 23);

        let mut short_v6 = [0u8; 27];
        short_v6[0] = 28;
        short_v6[1] = AF_INET6;
        assert_eq!(sockaddr_fingerprint(&[]), None);
        assert_eq!(sockaddr_fingerprint(&[16]), None);
        assert_eq!(sockaddr_fingerprint(&[16, AF_INET, 0, 0, 1, 2, 3]), None);
        assert_eq!(sockaddr_fingerprint(&short_v6), None);
        assert_eq!(sockaddr_fingerprint(&[16, 1, 0, 0, 0, 0, 0, 0]), None);
        let mut ipv4_diff_len = ipv4_a;
        ipv4_diff_len[0] = 20;
        assert_eq!(
            sockaddr_fingerprint(&ipv4_a),
            sockaddr_fingerprint(&ipv4_diff_len)
        );
    }

    #[test]
    fn fuzz_sockaddr_fingerprint() {
        let mut rng = crate::tests::FuzzRng::new(0x4e65_7477_6f72_0001);
        let mut ipv4_hits = 0usize;
        let mut ipv6_hits = 0usize;
        let mut none_hits = 0usize;

        for len in (0..=64).chain([128, 256]) {
            for variant in 0..4 {
                let mut buf = Vec::with_capacity(len);
                for _ in 0..len {
                    buf.push(rng.next_u8());
                }
                if len >= 2 {
                    match variant {
                        0 => buf[1] = AF_INET,
                        1 => buf[1] = AF_INET6,
                        2 => buf[1] = u8::try_from(len % 256).unwrap(),
                        _ => {}
                    }
                }
                let first = sockaddr_fingerprint(&buf);
                let second = sockaddr_fingerprint(&buf);
                assert_eq!(first, second);

                if len >= SOCKADDR_IN_ADDR_END && buf[1] == AF_INET {
                    let fp = first.expect("AF_INET fingerprint");
                    assert_eq!(fp.len(), 7);
                    assert_eq!(fp[0], AF_INET);
                    let mut mutated = buf.clone();
                    mutated[0] = mutated[0].wrapping_add(1);
                    for byte in &mut mutated[SOCKADDR_IN_ADDR_END..] {
                        *byte = byte.wrapping_add(1);
                    }
                    assert_eq!(sockaddr_fingerprint(&mutated), Some(fp));
                    ipv4_hits += 1;
                } else if len >= SOCKADDR_IN6_LEN && buf[1] == AF_INET6 {
                    let fp = first.expect("AF_INET6 fingerprint");
                    assert_eq!(fp.len(), 23);
                    assert_eq!(fp[0], AF_INET6);
                    let mut mutated = buf.clone();
                    mutated[0] = mutated[0].wrapping_add(1);
                    for byte in &mut mutated[4..8] {
                        *byte = byte.wrapping_add(1);
                    }
                    for byte in &mut mutated[SOCKADDR_IN6_LEN..] {
                        *byte = byte.wrapping_add(1);
                    }
                    assert_eq!(sockaddr_fingerprint(&mutated), Some(fp));
                    ipv6_hits += 1;
                } else {
                    assert_eq!(first, None);
                    none_hits += 1;
                }
            }
        }

        assert!(ipv4_hits > 0 && ipv6_hits > 0 && none_hits > 0);
    }
}
