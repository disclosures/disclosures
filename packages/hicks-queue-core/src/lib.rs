//! Platform-neutral Hick's Queue state machine and layout geometry engine.
//!
//! Operates exclusively on opaque `WindowId` (`u64`) handles so two windows with
//! identical titles remain distinct. OS-specific discovery, activation, shortcuts,
//! menus, and permissions stay outside this crate.

pub type WindowId = u64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaneKey {
    Focus,
    Reference,
    Pinned,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Focus,
    Reference(Option<usize>),
    Pinned,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lane {
    pub slots: Vec<Option<WindowId>>,
    pub waiting: Vec<WindowId>,
}

impl Lane {
    pub fn new(slot_count: usize) -> Self {
        Self {
            slots: vec![None; slot_count],
            waiting: Vec::new(),
        }
    }

    pub fn contains(&self, win: WindowId) -> bool {
        self.slots.contains(&Some(win)) || self.waiting.contains(&win)
    }

    pub fn active_windows(&self) -> Vec<WindowId> {
        self.slots.iter().copied().flatten().collect()
    }

    pub fn show(&mut self, win: WindowId, preferred: Option<usize>) {
        if self.slots.contains(&Some(win)) {
            return;
        }
        self.waiting.retain(|&w| w != win);
        let empty = self.slots.iter().position(|s| s.is_none());
        let index = match preferred {
            Some(i) if i < self.slots.len() => i,
            _ => empty.unwrap_or(0),
        };
        if let Some(displaced) = self.slots[index] {
            self.waiting.insert(0, displaced);
        }
        self.slots[index] = Some(win);
    }

    pub fn remove(&mut self, win: WindowId) -> bool {
        let mut removed = false;
        if let Some(idx) = self.slots.iter().position(|&s| s == Some(win)) {
            self.slots[idx] = if self.waiting.is_empty() {
                None
            } else {
                Some(self.waiting.remove(0))
            };
            removed = true;
        }
        let before = self.waiting.len();
        self.waiting.retain(|&w| w != win);
        removed || self.waiting.len() != before
    }
}

/// Capacity-bounded FIFO queue used outside Queue Layout.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FifoQueue {
    queue: Vec<WindowId>,
}

impl FifoQueue {
    pub fn new() -> Self {
        Self { queue: Vec::new() }
    }

    pub fn len(&self) -> usize {
        self.queue.len()
    }

    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }

    pub fn items(&self) -> &[WindowId] {
        &self.queue
    }

    pub fn cooling_window(&self) -> Option<WindowId> {
        self.queue.first().copied()
    }

    pub fn contains(&self, win: WindowId) -> bool {
        self.queue.contains(&win)
    }

    pub fn push(&mut self, win: WindowId, capacity: usize) -> Vec<WindowId> {
        self.queue.retain(|&w| w != win);
        self.queue.push(win);
        self.enforce(capacity)
    }

    pub fn remove(&mut self, win: WindowId) {
        self.queue.retain(|&w| w != win);
    }

    pub fn rebuild(&mut self, windows: &[WindowId]) {
        let mut next: Vec<WindowId> = self
            .queue
            .iter()
            .copied()
            .filter(|w| windows.contains(w))
            .collect();
        for &w in windows {
            if !next.contains(&w) {
                next.push(w);
            }
        }
        self.queue = next;
    }

    pub fn enforce(&mut self, capacity: usize) -> Vec<WindowId> {
        let mut evicted = Vec::new();
        while self.queue.len() > capacity {
            evicted.push(self.queue.remove(0));
        }
        evicted
    }

    pub fn clear(&mut self) {
        self.queue.clear();
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub focus: Lane,
    pub reference: Lane,
    pub pinned: Lane,
    pub pin_collapsed: bool,
    pub hidden: Vec<WindowId>,
    pub focus_ratio: f64,
    pub top_ratio: f64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutGeometry {
    pub queue_area: Rect,
    pub focus: Option<(WindowId, Rect)>,
    pub references: Vec<(WindowId, Rect)>,
    pub sidebar: Option<(WindowId, Rect)>,
    pub sidebar_tab: Option<Rect>,
    pub sidebar_reserved: i32,
}

#[derive(Clone, Debug)]
pub struct QueueEngine {
    pub focus: Lane,
    pub reference: Lane,
    pub pinned: Lane,
    pub pin_collapsed: bool,
    pub hidden: Vec<WindowId>,
    pub focus_ratio: f64,
    pub top_ratio: f64,
    pub snapshots: Vec<Snapshot>,
}

const DEFAULT_FOCUS_RATIO: f64 = 2.0 / 3.0;
const DEFAULT_TOP_RATIO: f64 = 0.5;

fn clamp_ratio(r: f64) -> f64 {
    r.clamp(0.2, 0.8)
}

/// JS-compatible Math.round (half toward +infinity) for positive/non-negative pixel math.
fn js_round(v: f64) -> i32 {
    (v + 0.5).floor() as i32
}

impl Default for QueueEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl QueueEngine {
    pub fn new() -> Self {
        Self {
            focus: Lane::new(1),
            reference: Lane::new(1),
            pinned: Lane::new(1),
            pin_collapsed: false,
            hidden: Vec::new(),
            focus_ratio: DEFAULT_FOCUS_RATIO,
            top_ratio: DEFAULT_TOP_RATIO,
            snapshots: Vec::new(),
        }
    }

    pub fn lane(&self, key: LaneKey) -> &Lane {
        match key {
            LaneKey::Focus => &self.focus,
            LaneKey::Reference => &self.reference,
            LaneKey::Pinned => &self.pinned,
        }
    }

    pub fn lane_mut(&mut self, key: LaneKey) -> &mut Lane {
        match key {
            LaneKey::Focus => &mut self.focus,
            LaneKey::Reference => &mut self.reference,
            LaneKey::Pinned => &mut self.pinned,
        }
    }

    pub fn lane_for(&self, win: WindowId) -> Option<LaneKey> {
        if self.focus.contains(win) {
            Some(LaneKey::Focus)
        } else if self.reference.contains(win) {
            Some(LaneKey::Reference)
        } else if self.pinned.contains(win) {
            Some(LaneKey::Pinned)
        } else {
            None
        }
    }

    pub fn start(&mut self, visible: &[WindowId], active: Option<WindowId>) {
        self.focus = Lane::new(1);
        self.reference = Lane::new(1);
        self.hidden.clear();
        self.focus_ratio = DEFAULT_FOCUS_RATIO;
        self.top_ratio = DEFAULT_TOP_RATIO;

        let filtered: Vec<WindowId> = visible
            .iter()
            .copied()
            .filter(|w| !self.pinned.contains(*w))
            .collect();

        if let Some(a) = active {
            if filtered.contains(&a) {
                self.focus.show(a, Some(0));
            }
        }
        for w in filtered {
            if !self.focus.contains(w) && !self.reference.contains(w) {
                self.focus.waiting.push(w);
            }
        }
        if self.focus.slots[0].is_none() && !self.focus.waiting.is_empty() {
            self.focus.slots[0] = Some(self.focus.waiting.remove(0));
        }
        self.sync_hidden();
    }

    pub fn designate(&mut self, win: WindowId, role: Role) {
        let target_key = match role {
            Role::Focus => LaneKey::Focus,
            Role::Reference(_) => LaneKey::Reference,
            Role::Pinned => LaneKey::Pinned,
        };
        if let Some(old_key) = self.lane_for(win) {
            if old_key != target_key {
                self.lane_mut(old_key).remove(win);
                if old_key == LaneKey::Pinned && self.pinned.slots[0].is_none() {
                    self.pin_collapsed = false;
                }
            }
        }
        self.hidden.retain(|&w| w != win);
        match role {
            Role::Focus => self.focus.show(win, Some(0)),
            Role::Reference(slot) => self.reference.show(win, slot),
            Role::Pinned => {
                self.pinned.show(win, Some(0));
                self.pin_collapsed = false;
            }
        }
        self.sync_hidden();
    }

    pub fn minimize(&mut self, win: WindowId) -> Option<WindowId> {
        let key = self.lane_for(win)?;
        if key == LaneKey::Pinned {
            if self.pinned.slots[0] == Some(win) {
                if !self.pinned.waiting.is_empty() {
                    let next = self.pinned.waiting.remove(0);
                    self.pinned.slots[0] = Some(next);
                    self.pinned.waiting.push(win);
                    self.pin_collapsed = false;
                    self.sync_hidden();
                    return Some(next);
                } else {
                    self.pin_collapsed = true;
                    return None;
                }
            }
            return None;
        }
        let lane = self.lane_mut(key);
        let idx = lane.slots.iter().position(|&s| s == Some(win))?;
        let next = if lane.waiting.is_empty() {
            None
        } else {
            Some(lane.waiting.remove(0))
        };
        lane.slots[idx] = next;
        lane.waiting.push(win);
        self.sync_hidden();
        next
    }

    pub fn unminimize(&mut self, win: WindowId) {
        let Some(key) = self.lane_for(win) else {
            return;
        };
        if key == LaneKey::Pinned {
            if self.pinned.slots[0] == Some(win) {
                self.pin_collapsed = false;
            } else if self.pinned.waiting.contains(&win) {
                self.pinned.show(win, Some(0));
                self.pin_collapsed = false;
            }
            self.sync_hidden();
            return;
        }
        let lane = self.lane_mut(key);
        if lane.waiting.contains(&win) {
            lane.show(win, None);
            self.sync_hidden();
        }
    }

    pub fn cycle(&mut self, key: LaneKey) -> Option<WindowId> {
        if key == LaneKey::Pinned {
            let active = self.pinned.slots[0]?;
            if self.pinned.waiting.is_empty() {
                self.pin_collapsed = !self.pin_collapsed;
                return if self.pin_collapsed {
                    None
                } else {
                    Some(active)
                };
            }
            let next = self.pinned.waiting.remove(0);
            self.pinned.slots[0] = Some(next);
            self.pinned.waiting.push(active);
            self.pin_collapsed = false;
            self.sync_hidden();
            return Some(next);
        }
        let lane = self.lane_mut(key);
        if lane.waiting.is_empty() {
            return None;
        }
        let next = lane.waiting.remove(0);
        if let Some(current) = lane.slots[0] {
            lane.waiting.push(current);
        }
        lane.slots[0] = Some(next);
        self.sync_hidden();
        Some(next)
    }

    pub fn set_pin_collapsed(&mut self, collapsed: bool) {
        if self.pinned.slots[0].is_some() {
            self.pin_collapsed = collapsed;
        } else {
            self.pin_collapsed = false;
        }
    }

    pub fn unpin(&mut self, win: WindowId) {
        if !self.pinned.contains(win) {
            return;
        }
        self.pinned.remove(win);
        if self.pinned.slots[0].is_none() {
            self.pin_collapsed = false;
        }
        self.sync_hidden();
    }

    pub fn swap_reference(&mut self, ref_win: WindowId) -> bool {
        let Some(main) = self.focus.slots[0] else {
            return false;
        };
        let Some(idx) = self
            .reference
            .slots
            .iter()
            .position(|&s| s == Some(ref_win))
        else {
            return false;
        };
        self.reference.slots[idx] = Some(main);
        self.focus.slots[0] = Some(ref_win);
        self.sync_hidden();
        true
    }

    pub fn toggle_split(&mut self) {
        if self.reference.slots.len() == 1 {
            let next = if self.reference.waiting.is_empty() {
                None
            } else {
                Some(self.reference.waiting.remove(0))
            };
            self.reference.slots.push(next);
        } else if let Some(Some(win)) = self.reference.slots.pop() {
            self.reference.waiting.insert(0, win);
        }
        self.sync_hidden();
    }

    pub fn toggle_focus_ratio(&mut self) {
        if (self.focus_ratio - DEFAULT_FOCUS_RATIO).abs() < 0.03 {
            self.focus_ratio = 0.5;
        } else {
            self.focus_ratio = DEFAULT_FOCUS_RATIO;
        }
    }

    pub fn close(&mut self, win: WindowId) {
        self.hidden.retain(|&w| w != win);
        self.focus.remove(win);
        self.reference.remove(win);
        if self.pinned.remove(win) && self.pinned.slots[0].is_none() {
            self.pin_collapsed = false;
        }
        self.sync_hidden();
    }

    pub fn stop(&mut self) -> Vec<WindowId> {
        let mut reachable = Vec::new();
        for win in self
            .focus
            .active_windows()
            .into_iter()
            .chain(self.focus.waiting.iter().copied())
            .chain(self.reference.active_windows())
            .chain(self.reference.waiting.iter().copied())
            .chain(self.hidden.iter().copied())
        {
            if !reachable.contains(&win) {
                reachable.push(win);
            }
        }
        self.hidden.clear();
        reachable
    }

    pub fn resize_dividers(&mut self, queue_area: Rect, win: WindowId, before: Rect, after: Rect) {
        let main = self.focus.slots[0];
        let refs = self.reference.active_windows();
        let ref_idx = refs.iter().position(|&w| w == win);
        if main.is_some() && !refs.is_empty() && queue_area.width > 0 {
            let is_main = main == Some(win);
            let before_edge = if is_main {
                before.x + before.width
            } else {
                before.x
            };
            let after_edge = if is_main {
                after.x + after.width
            } else {
                after.x
            };
            if before_edge != after_edge {
                self.focus_ratio =
                    clamp_ratio((after_edge - queue_area.x) as f64 / queue_area.width as f64);
            }
        }
        if let Some(r_idx) = ref_idx {
            if refs.len() == 2 && queue_area.height > 0 {
                let before_edge = if r_idx == 0 {
                    before.y + before.height
                } else {
                    before.y
                };
                let after_edge = if r_idx == 0 {
                    after.y + after.height
                } else {
                    after.y
                };
                if before_edge != after_edge {
                    self.top_ratio =
                        clamp_ratio((after_edge - queue_area.y) as f64 / queue_area.height as f64);
                }
            }
        }
    }

    pub fn compute_layout(
        &self,
        work_area: Rect,
        sidebar_pref_width: i32,
        actual_sidebar_width: Option<i32>,
        tab_width: i32,
        gap: i32,
    ) -> LayoutGeometry {
        let right = work_area.x + work_area.width;
        let (sidebar, sidebar_tab, sidebar_reserved) = match self.pinned.slots[0] {
            Some(_pin_win) if self.pin_collapsed => {
                let tab_h = 88;
                let tab = Rect {
                    x: right - tab_width,
                    y: work_area.y + js_round((work_area.height - tab_h) as f64 / 2.0),
                    width: tab_width,
                    height: tab_h,
                };
                (None, Some(tab), (tab_width + gap).min(work_area.width - 1))
            }
            Some(pin_win) => {
                let preferred = sidebar_pref_width.min(js_round(work_area.width as f64 * 0.25));
                let actual = actual_sidebar_width.unwrap_or(preferred).max(preferred);
                let rect = Rect {
                    x: right - actual,
                    y: work_area.y,
                    width: actual,
                    height: work_area.height,
                };
                (
                    Some((pin_win, rect)),
                    None,
                    (actual + gap).min(work_area.width - 1),
                )
            }
            None => (None, None, 0),
        };

        let queue_area = Rect {
            x: work_area.x,
            y: work_area.y,
            width: (work_area.width - sidebar_reserved).max(1),
            height: work_area.height,
        };

        let main = self.focus.slots[0];
        let refs = self.reference.active_windows();
        let left = if main.is_some() && !refs.is_empty() {
            js_round(queue_area.width as f64 * self.focus_ratio)
        } else {
            0
        };

        let focus = main.map(|w| {
            (
                w,
                Rect {
                    x: queue_area.x,
                    y: queue_area.y,
                    width: if left > 0 { left } else { queue_area.width },
                    height: queue_area.height,
                },
            )
        });

        let mut references = Vec::new();
        if !refs.is_empty() {
            let top = if refs.len() == 2 {
                js_round(queue_area.height as f64 * self.top_ratio)
            } else {
                queue_area.height
            };
            references.push((
                refs[0],
                Rect {
                    x: queue_area.x + left,
                    y: queue_area.y,
                    width: queue_area.width - left,
                    height: top,
                },
            ));
            if refs.len() == 2 {
                references.push((
                    refs[1],
                    Rect {
                        x: queue_area.x + left,
                        y: queue_area.y + top,
                        width: queue_area.width - left,
                        height: queue_area.height - top,
                    },
                ));
            }
        }

        LayoutGeometry {
            queue_area,
            focus,
            references,
            sidebar,
            sidebar_tab,
            sidebar_reserved,
        }
    }

    pub fn capture_snapshot(&self) -> Snapshot {
        Snapshot {
            focus: self.focus.clone(),
            reference: self.reference.clone(),
            pinned: self.pinned.clone(),
            pin_collapsed: self.pin_collapsed,
            hidden: self.hidden.clone(),
            focus_ratio: self.focus_ratio,
            top_ratio: self.top_ratio,
        }
    }

    pub fn same_snapshot(a: &Snapshot, b: &Snapshot) -> bool {
        a.focus == b.focus
            && a.reference == b.reference
            && a.pinned == b.pinned
            && a.pin_collapsed == b.pin_collapsed
            && a.hidden == b.hidden
            && a.focus_ratio.to_bits() == b.focus_ratio.to_bits()
            && a.top_ratio.to_bits() == b.top_ratio.to_bits()
    }

    pub fn push_snapshot(&mut self) {
        let snap = self.capture_snapshot();
        if self
            .snapshots
            .last()
            .is_none_or(|prev| !Self::same_snapshot(prev, &snap))
        {
            self.snapshots.push(snap);
        }
    }

    pub fn undo(&mut self, eligible: &[WindowId], live_pins: &[WindowId]) -> bool {
        let Some(snap) = self.snapshots.pop() else {
            return false;
        };
        self.restore_snapshot(&snap, eligible, live_pins);
        true
    }

    pub fn restore_snapshot(
        &mut self,
        snapshot: &Snapshot,
        eligible: &[WindowId],
        live_pins: &[WindowId],
    ) {
        let prev_hidden = self.hidden.clone();
        self.focus_ratio = snapshot.focus_ratio;
        self.top_ratio = snapshot.top_ratio;

        let mut unassigned = Vec::new();
        for &w in eligible {
            if !snapshot.focus.contains(w)
                && !snapshot.reference.contains(w)
                && !unassigned.contains(&w)
            {
                unassigned.push(w);
            }
        }

        let mut next_hidden: Vec<WindowId> = snapshot
            .hidden
            .iter()
            .copied()
            .filter(|w| eligible.contains(w))
            .collect();
        for &w in &unassigned {
            if prev_hidden.contains(&w) && !next_hidden.contains(&w) {
                next_hidden.push(w);
            }
        }

        let restore_lane = |lane: &Lane, newcomers: &[WindowId], live: &[WindowId]| -> Lane {
            let mut waiting: Vec<WindowId> = lane
                .waiting
                .iter()
                .copied()
                .filter(|w| live.contains(w))
                .collect();
            for &w in newcomers {
                if !waiting.contains(&w) {
                    waiting.push(w);
                }
            }
            let slots: Vec<Option<WindowId>> = lane
                .slots
                .iter()
                .map(|slot| match slot {
                    Some(w) if live.contains(w) => Some(*w),
                    Some(_) => {
                        if waiting.is_empty() {
                            None
                        } else {
                            Some(waiting.remove(0))
                        }
                    }
                    None => None,
                })
                .collect();
            Lane { slots, waiting }
        };

        self.focus = restore_lane(&snapshot.focus, &unassigned, eligible);
        self.reference = restore_lane(&snapshot.reference, &[], eligible);

        let mut extra_pins = Vec::new();
        for &w in live_pins {
            if !snapshot.pinned.contains(w) && !extra_pins.contains(&w) {
                extra_pins.push(w);
            }
        }
        self.pinned = restore_lane(&snapshot.pinned, &extra_pins, live_pins);
        self.pin_collapsed = if self.pinned.slots[0].is_some() {
            snapshot.pin_collapsed
        } else {
            false
        };

        for w in self
            .focus
            .active_windows()
            .into_iter()
            .chain(self.reference.active_windows())
        {
            next_hidden.retain(|&h| h != w);
        }
        self.hidden = next_hidden;
    }

    fn sync_hidden(&mut self) {
        let visible: Vec<WindowId> = self
            .focus
            .active_windows()
            .into_iter()
            .chain(self.reference.active_windows())
            .chain(self.pinned.active_windows())
            .collect();
        self.hidden.retain(|w| !visible.contains(w));
        for &w in self
            .focus
            .waiting
            .iter()
            .chain(self.reference.waiting.iter())
        {
            if !self.hidden.contains(&w) {
                self.hidden.push(w);
            }
        }
    }
}

// ── WebAssembly C-ABI exports (zero external crates) ─────────────────────────

#[cfg(target_arch = "wasm32")]
mod wasm_abi {
    use super::*;

    fn decode_lane(code: u32) -> LaneKey {
        match code {
            0 => LaneKey::Focus,
            1 => LaneKey::Reference,
            _ => LaneKey::Pinned,
        }
    }

    #[no_mangle]
    pub extern "C" fn hq_new() -> *mut QueueEngine {
        Box::into_raw(Box::new(QueueEngine::new()))
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_free(ptr: *mut QueueEngine) {
        if !ptr.is_null() {
            drop(Box::from_raw(ptr));
        }
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_designate(
        ptr: *mut QueueEngine,
        win_id: u64,
        role_code: u32,
        slot_idx: i32,
    ) {
        let engine = &mut *ptr;
        let role = match role_code {
            0 => Role::Focus,
            1 => Role::Reference(if slot_idx >= 0 {
                Some(slot_idx as usize)
            } else {
                None
            }),
            _ => Role::Pinned,
        };
        engine.designate(win_id, role);
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_minimize(ptr: *mut QueueEngine, win_id: u64) -> u64 {
        let engine = &mut *ptr;
        engine.minimize(win_id).unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_unminimize(ptr: *mut QueueEngine, win_id: u64) {
        let engine = &mut *ptr;
        engine.unminimize(win_id);
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_cycle(ptr: *mut QueueEngine, lane_code: u32) -> u64 {
        let engine = &mut *ptr;
        engine.cycle(decode_lane(lane_code)).unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_swap(ptr: *mut QueueEngine, ref_win_id: u64) -> u32 {
        let engine = &mut *ptr;
        u32::from(engine.swap_reference(ref_win_id))
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_toggle_split(ptr: *mut QueueEngine) {
        let engine = &mut *ptr;
        engine.toggle_split();
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_toggle_ratio(ptr: *mut QueueEngine) {
        let engine = &mut *ptr;
        engine.toggle_focus_ratio();
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_unpin(ptr: *mut QueueEngine, win_id: u64) {
        let engine = &mut *ptr;
        engine.unpin(win_id);
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_close(ptr: *mut QueueEngine, win_id: u64) {
        let engine = &mut *ptr;
        engine.close(win_id);
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_active_in_lane(
        ptr: *const QueueEngine,
        lane_code: u32,
        slot_idx: u32,
    ) -> u64 {
        let engine = &*ptr;
        engine
            .lane(decode_lane(lane_code))
            .slots
            .get(slot_idx as usize)
            .copied()
            .flatten()
            .unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_waiting_len(ptr: *const QueueEngine, lane_code: u32) -> u32 {
        let engine = &*ptr;
        engine.lane(decode_lane(lane_code)).waiting.len() as u32
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_waiting_at(
        ptr: *const QueueEngine,
        lane_code: u32,
        idx: u32,
    ) -> u64 {
        let engine = &*ptr;
        engine
            .lane(decode_lane(lane_code))
            .waiting
            .get(idx as usize)
            .copied()
            .unwrap_or(0)
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_pin_collapsed(ptr: *const QueueEngine) -> u32 {
        let engine = &*ptr;
        u32::from(engine.pin_collapsed)
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_snapshot_push(ptr: *mut QueueEngine) {
        let engine = &mut *ptr;
        engine.push_snapshot();
    }

    #[no_mangle]
    pub unsafe extern "C" fn hq_snapshot_undo(ptr: *mut QueueEngine) -> u32 {
        let engine = &mut *ptr;
        let eligible: Vec<WindowId> = engine
            .focus
            .active_windows()
            .into_iter()
            .chain(engine.focus.waiting.iter().copied())
            .chain(engine.reference.active_windows())
            .chain(engine.reference.waiting.iter().copied())
            .collect();
        let live_pins: Vec<WindowId> = engine
            .pinned
            .active_windows()
            .into_iter()
            .chain(engine.pinned.waiting.iter().copied())
            .collect();
        u32::from(engine.undo(&eligible, &live_pins))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roadmap_canonical_port_example() {
        let mut engine = QueueEngine::new();
        let (a, b, c, d) = (1, 2, 3, 4);
        engine.start(&[a, b, c], Some(a));
        engine.designate(c, Role::Reference(None));
        engine.designate(d, Role::Pinned);

        assert_eq!(engine.focus.slots, vec![Some(a)]);
        assert_eq!(engine.focus.waiting, vec![b]);
        assert_eq!(engine.reference.slots, vec![Some(c)]);
        assert_eq!(engine.pinned.slots, vec![Some(d)]);

        // Minimize A -> B takes its place, C and D stay put.
        assert_eq!(engine.minimize(a), Some(b));
        assert_eq!(engine.focus.slots, vec![Some(b)]);
        assert_eq!(engine.focus.waiting, vec![a]);
        assert_eq!(engine.reference.slots, vec![Some(c)]);
        assert_eq!(engine.pinned.slots, vec![Some(d)]);

        // Swap B and C; Undo restores B and C, D stays pinned throughout.
        engine.push_snapshot();
        assert!(engine.swap_reference(c));
        assert_eq!(engine.focus.slots, vec![Some(c)]);
        assert_eq!(engine.reference.slots, vec![Some(b)]);
        assert_eq!(engine.pinned.slots, vec![Some(d)]);

        assert!(engine.undo(&[a, b, c], &[d]));
        assert_eq!(engine.focus.slots, vec![Some(b)]);
        assert_eq!(engine.reference.slots, vec![Some(c)]);
        assert_eq!(engine.pinned.slots, vec![Some(d)]);

        // Quitting leaves every managed window reachable.
        let reachable = engine.stop();
        assert!(reachable.contains(&a));
        assert!(reachable.contains(&b));
        assert!(reachable.contains(&c));
    }

    #[test]
    fn sidebar_pin_queue_advances_on_minimize_and_collapses_single_pin() {
        let mut engine = QueueEngine::new();
        let (p1, p2, p3) = (10, 20, 30);
        engine.designate(p1, Role::Pinned);
        // Single pin minimize collapses instead of emptying.
        assert_eq!(engine.minimize(p1), None);
        assert!(engine.pin_collapsed);
        assert_eq!(engine.pinned.slots, vec![Some(p1)]);

        // Adding p2 expands and puts p1 in waiting.
        engine.designate(p2, Role::Pinned);
        assert!(!engine.pin_collapsed);
        assert_eq!(engine.pinned.slots, vec![Some(p2)]);
        assert_eq!(engine.pinned.waiting, vec![p1]);

        engine.designate(p3, Role::Pinned);
        assert_eq!(engine.pinned.slots, vec![Some(p3)]);
        assert_eq!(engine.pinned.waiting, vec![p2, p1]);

        // Minimize active pin advances p2 and queues p3 at the back.
        assert_eq!(engine.minimize(p3), Some(p2));
        assert!(!engine.pin_collapsed);
        assert_eq!(engine.pinned.slots, vec![Some(p2)]);
        assert_eq!(engine.pinned.waiting, vec![p1, p3]);

        // Explicit cycle rotates p1 into view.
        assert_eq!(engine.cycle(LaneKey::Pinned), Some(p1));
        assert_eq!(engine.pinned.slots, vec![Some(p1)]);
        assert_eq!(engine.pinned.waiting, vec![p3, p2]);

        // Closing active pin promotes p3.
        engine.close(p1);
        assert_eq!(engine.pinned.slots, vec![Some(p3)]);
        assert_eq!(engine.pinned.waiting, vec![p2]);
    }

    #[test]
    fn three_way_role_designation_and_geometry_resize() {
        let mut engine = QueueEngine::new();
        let (w1, w2, w3, w4) = (1, 2, 3, 4);
        engine.start(&[w1, w2, w3, w4], Some(w1));
        engine.designate(w2, Role::Reference(None));
        engine.toggle_split();
        engine.designate(w3, Role::Reference(Some(1)));
        engine.designate(w4, Role::Pinned);

        // Moving pinned w4 to Focus vacates Pinned and replaces w1.
        engine.designate(w4, Role::Focus);
        assert_eq!(engine.pinned.slots, vec![None]);
        assert_eq!(engine.focus.slots, vec![Some(w4)]);
        assert_eq!(engine.focus.waiting, vec![w1]);

        // Geometry matches GNOME extension math.
        let area = Rect {
            x: -1200,
            y: 32,
            width: 1200,
            height: 801,
        };
        let geom = engine.compute_layout(area, 400, None, 28, 8);
        assert_eq!(geom.queue_area.width, 1200);
        assert_eq!(geom.focus.unwrap().1.width, 800);
        assert_eq!(geom.references.len(), 2);
        assert_eq!(geom.references[0].1.height, 401);
        assert_eq!(geom.references[1].1.height, 400);

        engine.toggle_focus_ratio();
        let half = engine.compute_layout(area, 400, None, 28, 8);
        assert_eq!(half.focus.unwrap().1.width, 600);
    }
}
