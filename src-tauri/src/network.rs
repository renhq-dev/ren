use std::time::{Duration, Instant};

pub const COALESCE_DELAY: Duration = Duration::from_millis(400);
pub const MAX_COALESCE_DELAY: Duration = Duration::from_millis(1_500);

const AF_INET: u8 = 2;
const AF_INET6: u8 = 30;
const SOCKADDR_IN_ADDR_END: usize = 8;
const SOCKADDR_IN6_LEN: usize = 28;

pub fn sockaddr_fingerprint(raw: &[u8]) -> Option<Vec<u8>> {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum PathStatus {
    Invalid,
    Satisfied,
    Unsatisfied,
    Satisfiable,
}

impl PathStatus {
    #[cfg(any(target_os = "ios", test))]
    pub fn from_raw(raw: i32) -> Self {
        match raw {
            1 => Self::Satisfied,
            2 => Self::Unsatisfied,
            3 => Self::Satisfiable,
            _ => Self::Invalid,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum InterfaceKind {
    Other,
    Wifi,
    Cellular,
    Wired,
    Loopback,
}

impl InterfaceKind {
    #[cfg(any(target_os = "ios", test))]
    pub fn from_raw(raw: i32) -> Self {
        match raw {
            1 => Self::Wifi,
            2 => Self::Cellular,
            3 => Self::Wired,
            4 => Self::Loopback,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct InterfaceSnapshot {
    pub index: u32,
    pub kind: InterfaceKind,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PathFlags(u8);

impl PathFlags {
    pub const EMPTY: Self = Self(0);
    pub const EXPENSIVE: u8 = 1 << 0;
    pub const CONSTRAINED: u8 = 1 << 1;
    pub const IPV4: u8 = 1 << 2;
    pub const IPV6: u8 = 1 << 3;

    pub const fn with_if(self, bit: u8, enabled: bool) -> Self {
        if enabled { Self(self.0 | bit) } else { self }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PathSnapshot {
    pub status: PathStatus,
    pub flags: PathFlags,
    pub interfaces: Vec<InterfaceSnapshot>,
    pub gateways: Vec<Vec<u8>>,
}

impl PathSnapshot {
    pub fn normalized(mut self) -> Self {
        self.interfaces.sort_unstable();
        self.interfaces.dedup();
        self.gateways.sort();
        self.gateways.dedup();
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScheduledWake {
    pub generation: u64,
    pub delay: Duration,
}

#[derive(Default)]
pub struct NetworkMonitorState {
    last_path: Option<PathSnapshot>,
    pending_generation: Option<u64>,
    next_generation: u64,
    first_pending_at: Option<Instant>,
}

impl NetworkMonitorState {
    pub fn observe(&mut self, snapshot: PathSnapshot, now: Instant) -> Option<ScheduledWake> {
        let snapshot = snapshot.normalized();
        let Some(previous) = self.last_path.as_ref() else {
            self.last_path = Some(snapshot);
            return None;
        };
        if snapshot.status != PathStatus::Satisfied {
            self.last_path = Some(snapshot);
            self.clear_pending();
            return None;
        }
        let became_satisfied = previous.status != PathStatus::Satisfied;
        let fingerprint_changed = *previous != snapshot;
        self.last_path = Some(snapshot);
        if !became_satisfied && !fingerprint_changed {
            return None;
        }
        self.next_generation = self.next_generation.wrapping_add(1);
        let generation = self.next_generation;
        let first = *self.first_pending_at.get_or_insert(now);
        let max_deadline = first + MAX_COALESCE_DELAY;
        let target_deadline = (now + COALESCE_DELAY).min(max_deadline);
        let delay = target_deadline.saturating_duration_since(now);
        self.pending_generation = Some(generation);
        Some(ScheduledWake { generation, delay })
    }

    pub fn take_ready(&mut self, generation: u64) -> bool {
        if self.pending_generation != Some(generation) {
            return false;
        }
        self.clear_pending();
        true
    }

    pub fn clear_pending(&mut self) {
        self.pending_generation = None;
        self.first_pending_at = None;
    }
}

#[cfg(target_os = "ios")]
#[allow(unsafe_code)]
mod ios {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;

    use block2::{DynBlock, RcBlock, StackBlock};
    use dispatch2::{DispatchQueue, DispatchQueueAttr, DispatchRetained, DispatchTime};
    use objc2::runtime::Bool;

    use super::{
        AF_INET, AF_INET6, InterfaceKind, InterfaceSnapshot, NetworkMonitorState, PathFlags,
        PathSnapshot, PathStatus, SOCKADDR_IN_ADDR_END, SOCKADDR_IN6_LEN, sockaddr_fingerprint,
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

    #[derive(Default)]
    struct MonitorRuntime {
        cancelled: bool,
        state: NetworkMonitorState,
    }

    pub struct NetworkMonitor {
        monitor: NonNull<NwPathMonitor>,
        _queue: DispatchRetained<DispatchQueue>,
        shared: Arc<Mutex<MonitorRuntime>>,
    }

    unsafe impl Send for NetworkMonitor {}
    unsafe impl Sync for NetworkMonitor {}

    impl Drop for NetworkMonitor {
        fn drop(&mut self) {
            {
                let mut runtime = crate::lock_unpoisoned(&self.shared);
                runtime.cancelled = true;
                runtime.state.clear_pending();
            }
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
        let status = PathStatus::from_raw(unsafe { nw_path_get_status(path) });
        let expensive = unsafe { nw_path_is_expensive(path) };
        let constrained = unsafe { nw_path_is_constrained(path) };
        let has_ipv4 = unsafe { nw_path_has_ipv4(path) };
        let has_ipv6 = unsafe { nw_path_has_ipv6(path) };

        let interfaces = RefCell::new(Vec::new());
        let enum_interfaces = StackBlock::new(|interface: *mut c_void| -> Bool {
            let interface = interface.cast::<NwInterface>();
            if !interface.is_null() {
                let index = unsafe { nw_interface_get_index(interface) };
                let kind = InterfaceKind::from_raw(unsafe { nw_interface_get_type(interface) });
                interfaces
                    .borrow_mut()
                    .push(InterfaceSnapshot { index, kind });
            }
            Bool::YES
        });
        unsafe { nw_path_enumerate_interfaces(path, &enum_interfaces) };

        let gateways = RefCell::new(Vec::new());
        let enum_gateways = StackBlock::new(|endpoint: *mut c_void| -> Bool {
            let endpoint = endpoint.cast::<NwEndpoint>();
            if !endpoint.is_null() {
                let addr = unsafe { nw_endpoint_get_address(endpoint) };
                if let Some(bytes) = read_sockaddr_bytes(addr) {
                    gateways.borrow_mut().push(bytes);
                }
            }
            Bool::YES
        });
        unsafe { nw_path_enumerate_gateways(path, &enum_gateways) };

        PathSnapshot {
            status,
            flags: PathFlags::EMPTY
                .with_if(PathFlags::EXPENSIVE, expensive)
                .with_if(PathFlags::CONSTRAINED, constrained)
                .with_if(PathFlags::IPV4, has_ipv4)
                .with_if(PathFlags::IPV6, has_ipv6),
            interfaces: interfaces.into_inner(),
            gateways: gateways.into_inner(),
        }
        .normalized()
    }

    pub fn observe(on_wake: impl Fn() + Send + Sync + 'static) -> Option<NetworkMonitor> {
        let monitor = NonNull::new(unsafe { nw_path_monitor_create() })?;
        let queue = DispatchQueue::new("dev.renhq.ren.network-monitor", DispatchQueueAttr::SERIAL);
        let shared = Arc::new(Mutex::new(MonitorRuntime::default()));
        let on_wake: Arc<dyn Fn() + Send + Sync> = Arc::new(on_wake);

        let handler_shared = shared.clone();
        let handler_queue = queue.clone();
        let handler = RcBlock::new(move |path: *mut c_void| {
            let path = path.cast::<NwPath>();
            if path.is_null() {
                return;
            }
            let snapshot = snapshot_path(path);
            let scheduled = {
                let mut runtime = crate::lock_unpoisoned(&handler_shared);
                if runtime.cancelled {
                    return;
                }
                runtime.state.observe(snapshot, Instant::now())
            };
            let Some(scheduled) = scheduled else {
                return;
            };
            let Ok(when) = DispatchTime::try_from(scheduled.delay) else {
                return;
            };
            let wake_shared = handler_shared.clone();
            let wake_cb = on_wake.clone();
            let _ = handler_queue.after(when, move || {
                let should_fire = {
                    let mut runtime = crate::lock_unpoisoned(&wake_shared);
                    !runtime.cancelled && runtime.state.take_ready(scheduled.generation)
                };
                if should_fire {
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

    fn wifi_path() -> PathSnapshot {
        PathSnapshot {
            status: PathStatus::Satisfied,
            flags: PathFlags::EMPTY.with_if(PathFlags::IPV4, true),
            interfaces: vec![InterfaceSnapshot {
                index: 5,
                kind: InterfaceKind::Wifi,
            }],
            gateways: vec![vec![16, 2, 0, 0, 192, 168, 1, 1]],
        }
    }

    fn cellular_path() -> PathSnapshot {
        PathSnapshot {
            status: PathStatus::Satisfied,
            flags: PathFlags::EMPTY
                .with_if(PathFlags::EXPENSIVE, true)
                .with_if(PathFlags::IPV4, true)
                .with_if(PathFlags::IPV6, true),
            interfaces: vec![InterfaceSnapshot {
                index: 12,
                kind: InterfaceKind::Cellular,
            }],
            gateways: vec![vec![16, 2, 0, 0, 10, 0, 0, 1]],
        }
    }

    fn unsatisfied_path() -> PathSnapshot {
        PathSnapshot {
            status: PathStatus::Unsatisfied,
            flags: PathFlags::default(),
            interfaces: vec![],
            gateways: vec![],
        }
    }

    #[test]
    fn skips_initial_callback_so_launch_does_not_fire_spurious_wake() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        assert_eq!(state.observe(wifi_path(), t0), None);
        assert_eq!(
            state.observe(wifi_path(), t0 + Duration::from_secs(1)),
            None
        );
    }

    #[test]
    fn ignores_identical_path_regardless_of_interface_or_gateway_order() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        let mut first = wifi_path();
        first.interfaces.push(InterfaceSnapshot {
            index: 19,
            kind: InterfaceKind::Other,
        });
        first.gateways.push(vec![16, 2, 0, 0, 100, 64, 0, 1]);

        let mut reordered = first.clone();
        reordered.interfaces.reverse();
        reordered.gateways.reverse();

        assert_eq!(state.observe(first, t0), None);
        assert_eq!(state.observe(reordered, t0 + Duration::from_secs(1)), None);
    }

    #[test]
    fn triggers_when_transitioning_from_unsatisfied_to_satisfied() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        assert_eq!(state.observe(unsatisfied_path(), t0), None);

        let scheduled = state
            .observe(cellular_path(), t0 + Duration::from_secs(2))
            .unwrap();
        assert_eq!(scheduled.delay, COALESCE_DELAY);
        assert!(state.take_ready(scheduled.generation));
        assert!(!state.take_ready(scheduled.generation));
    }

    #[test]
    fn triggers_when_satisfied_path_interfaces_flags_or_gateways_change() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        assert_eq!(state.observe(wifi_path(), t0), None);

        let wifi_to_cell = state
            .observe(cellular_path(), t0 + Duration::from_secs(1))
            .unwrap();
        assert!(state.take_ready(wifi_to_cell.generation));

        let mut with_tailscale = cellular_path();
        with_tailscale.interfaces.push(InterfaceSnapshot {
            index: 21,
            kind: InterfaceKind::Other,
        });
        let vpn_up = state
            .observe(with_tailscale.clone(), t0 + Duration::from_secs(2))
            .unwrap();
        assert!(state.take_ready(vpn_up.generation));

        let mut constrained = with_tailscale.clone();
        constrained.flags = constrained.flags.with_if(PathFlags::CONSTRAINED, true);
        let constrained_change = state
            .observe(constrained, t0 + Duration::from_secs(3))
            .unwrap();
        assert!(state.take_ready(constrained_change.generation));

        let mut new_gateway = with_tailscale;
        new_gateway.flags = new_gateway.flags.with_if(PathFlags::CONSTRAINED, true);
        new_gateway.gateways = vec![vec![16, 2, 0, 0, 10, 0, 0, 2]];
        let gw_change = state
            .observe(new_gateway, t0 + Duration::from_secs(4))
            .unwrap();
        assert!(state.take_ready(gw_change.generation));
    }

    #[test]
    fn coalesces_rapid_bursts_and_cancels_pending_wake_when_path_drops() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        assert_eq!(state.observe(wifi_path(), t0), None);

        let first = state
            .observe(cellular_path(), t0 + Duration::from_millis(100))
            .unwrap();
        let mut with_vpn = cellular_path();
        with_vpn.interfaces.push(InterfaceSnapshot {
            index: 22,
            kind: InterfaceKind::Other,
        });
        let second = state
            .observe(with_vpn, t0 + Duration::from_millis(250))
            .unwrap();
        assert_ne!(first.generation, second.generation);
        assert!(!state.take_ready(first.generation));
        assert!(state.take_ready(second.generation));

        let third = state
            .observe(wifi_path(), t0 + Duration::from_secs(2))
            .unwrap();
        assert_eq!(
            state.observe(unsatisfied_path(), t0 + Duration::from_millis(2_100)),
            None
        );
        assert!(!state.take_ready(third.generation));
    }

    #[test]
    fn caps_debounce_delay_during_continuous_flapping() {
        let mut state = NetworkMonitorState::default();
        let t0 = Instant::now();
        assert_eq!(state.observe(wifi_path(), t0), None);

        let mut last = None;
        for step in 0..8 {
            let at = t0 + Duration::from_millis(step * 250);
            let path = if step % 2 == 0 {
                cellular_path()
            } else {
                wifi_path()
            };
            last = state.observe(path, at);
        }
        let capped = last.unwrap();
        assert_eq!(capped.delay, Duration::ZERO);
        assert!(state.take_ready(capped.generation));
    }

    #[test]
    fn maps_raw_apple_network_enum_values() {
        assert_eq!(PathStatus::from_raw(0), PathStatus::Invalid);
        assert_eq!(PathStatus::from_raw(1), PathStatus::Satisfied);
        assert_eq!(PathStatus::from_raw(2), PathStatus::Unsatisfied);
        assert_eq!(PathStatus::from_raw(3), PathStatus::Satisfiable);
        assert_eq!(PathStatus::from_raw(99), PathStatus::Invalid);

        assert_eq!(InterfaceKind::from_raw(0), InterfaceKind::Other);
        assert_eq!(InterfaceKind::from_raw(1), InterfaceKind::Wifi);
        assert_eq!(InterfaceKind::from_raw(2), InterfaceKind::Cellular);
        assert_eq!(InterfaceKind::from_raw(3), InterfaceKind::Wired);
        assert_eq!(InterfaceKind::from_raw(4), InterfaceKind::Loopback);
        assert_eq!(InterfaceKind::from_raw(99), InterfaceKind::Other);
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

    fn random_path_snapshot(rng: &mut crate::tests::FuzzRng) -> PathSnapshot {
        let status = match rng.next_usize(10) {
            0..=6 => PathStatus::Satisfied,
            7 => PathStatus::Unsatisfied,
            8 => PathStatus::Satisfiable,
            _ => PathStatus::Invalid,
        };
        let flags = PathFlags::EMPTY
            .with_if(PathFlags::EXPENSIVE, rng.next_bool())
            .with_if(PathFlags::CONSTRAINED, rng.next_bool())
            .with_if(PathFlags::IPV4, rng.next_bool())
            .with_if(PathFlags::IPV6, rng.next_bool());
        let iface_count = rng.next_usize(4);
        let mut interfaces = Vec::with_capacity(iface_count);
        for _ in 0..iface_count {
            interfaces.push(InterfaceSnapshot {
                index: u32::from(rng.next_u8() % 4),
                kind: InterfaceKind::from_raw(i32::from(rng.next_u8() % 6)),
            });
        }
        let gw_count = rng.next_usize(3);
        let mut gateways = Vec::with_capacity(gw_count);
        for _ in 0..gw_count {
            gateways.push(vec![AF_INET, 0, 0, 10, 0, 0, rng.next_u8() % 4]);
        }
        PathSnapshot {
            status,
            flags,
            interfaces,
            gateways,
        }
    }

    #[test]
    fn fuzz_network_monitor_state_machine() {
        let mut rng = crate::tests::FuzzRng::new(0x4e65_7477_6f72_0002);
        let (mut wakes, mut zero_delays, mut cleared, mut taken) = (0usize, 0usize, 0usize, 0usize);

        for _ in 0..25 {
            let mut state = NetworkMonitorState::default();
            let mut now = Instant::now();
            let mut last_path: Option<PathSnapshot> = None;
            let mut pending_gen: Option<u64> = None;
            let mut first_pending_at: Option<Instant> = None;
            let mut highest_gen = 0u64;

            for _ in 0..50 {
                now += Duration::from_millis(u64::from(rng.next_u8()) * 2);
                match rng.next_usize(10) {
                    0..=7 => {
                        let raw = random_path_snapshot(&mut rng);
                        let normalized = raw.clone().normalized();
                        let scheduled = state.observe(raw, now);
                        match last_path.as_ref() {
                            None => {
                                assert_eq!(scheduled, None);
                                last_path = Some(normalized);
                            }
                            Some(prev) => {
                                if normalized.status != PathStatus::Satisfied {
                                    assert_eq!(scheduled, None);
                                    if let Some(old) = pending_gen.take() {
                                        assert!(!state.take_ready(old));
                                    }
                                    first_pending_at = None;
                                } else if prev.status != PathStatus::Satisfied
                                    || *prev != normalized
                                {
                                    let wake = scheduled.expect("expected wake");
                                    assert!(wake.generation > highest_gen);
                                    highest_gen = wake.generation;
                                    assert!(wake.delay <= COALESCE_DELAY);
                                    let first = *first_pending_at.get_or_insert(now);
                                    let expected_delay = (now + COALESCE_DELAY)
                                        .min(first + MAX_COALESCE_DELAY)
                                        .saturating_duration_since(now);
                                    assert_eq!(wake.delay, expected_delay);
                                    if let Some(old) = pending_gen {
                                        assert!(!state.take_ready(old));
                                    }
                                    pending_gen = Some(wake.generation);
                                    wakes += 1;
                                    if wake.delay == Duration::ZERO {
                                        zero_delays += 1;
                                    }
                                } else {
                                    assert_eq!(scheduled, None);
                                }
                                last_path = Some(normalized);
                            }
                        }
                    }
                    8 => {
                        let target = if rng.next_bool() {
                            pending_gen.unwrap_or(highest_gen.saturating_add(1))
                        } else {
                            highest_gen.saturating_sub(1)
                        };
                        let ok = state.take_ready(target);
                        if pending_gen == Some(target) {
                            assert!(ok);
                            assert!(!state.take_ready(target));
                            pending_gen = None;
                            first_pending_at = None;
                            taken += 1;
                        } else {
                            assert!(!ok);
                        }
                    }
                    _ => {
                        state.clear_pending();
                        state.clear_pending();
                        if let Some(old) = pending_gen.take() {
                            assert!(!state.take_ready(old));
                            cleared += 1;
                        }
                        first_pending_at = None;
                    }
                }
            }
        }

        assert!(wakes > 0 && zero_delays > 0 && cleared > 0 && taken > 0);
    }

    #[test]
    fn fuzz_path_enums_and_snapshot_normalization() {
        let mut rng = crate::tests::FuzzRng::new(0x4e65_7477_6f72_0003);
        let raw_ints = [i32::MIN, -1, 0, 1, 2, 3, 4, 5, 100, i32::MAX];
        for _ in 0..400 {
            let raw_status = if rng.next_bool() {
                *rng.choose(&raw_ints)
            } else {
                i32::from_le_bytes(rng.next_u64().to_le_bytes()[..4].try_into().unwrap())
            };
            let raw_iface = if rng.next_bool() {
                *rng.choose(&raw_ints)
            } else {
                i32::from_le_bytes(rng.next_u64().to_le_bytes()[..4].try_into().unwrap())
            };
            let status = PathStatus::from_raw(raw_status);
            let _ = InterfaceKind::from_raw(raw_iface);
            let flags = PathFlags::EMPTY
                .with_if(PathFlags::IPV4, rng.next_bool())
                .with_if(PathFlags::IPV6, rng.next_bool())
                .with_if(PathFlags::EXPENSIVE, rng.next_bool())
                .with_if(PathFlags::CONSTRAINED, rng.next_bool());
            let count = rng.next_usize(6);
            let mut interfaces = Vec::with_capacity(count);
            for _ in 0..count {
                interfaces.push(InterfaceSnapshot {
                    index: u32::try_from(rng.next_usize(16)).unwrap(),
                    kind: InterfaceKind::from_raw(i32::try_from(rng.next_usize(6)).unwrap()),
                });
            }
            let gw_count = rng.next_usize(6);
            let mut gateways = Vec::with_capacity(gw_count);
            for _ in 0..gw_count {
                gateways.push(rng.next_bytes(8));
            }
            let mut rev_interfaces = interfaces.clone();
            rev_interfaces.reverse();
            let mut rev_gateways = gateways.clone();
            rev_gateways.reverse();
            let a = PathSnapshot {
                status,
                flags,
                interfaces,
                gateways,
            }
            .normalized();
            let b = PathSnapshot {
                status,
                flags,
                interfaces: rev_interfaces,
                gateways: rev_gateways,
            }
            .normalized();
            assert_eq!(a, b);
            assert_eq!(a.clone().normalized(), a);
        }
    }
}
