// Session-only snapshots & platform-neutral queue engine helpers.
// Copy every mutable container, but keep opaque window identities intact so two
// terminals with identical titles remain distinct.

const DEFAULT_FOCUS_RATIO = 2 / 3;
const DEFAULT_TOP_RATIO = 0.5;

function copySlots(slots, eligible) {
    if (!slots)
        return undefined;
    const copy = new Map();
    for (const [win, slot] of slots) {
        if (!eligible || eligible.has(win))
            copy.set(win, {...slot});
    }
    return copy;
}

function copyLane(lane) {
    return {slots: [...lane.slots], waiting: [...lane.waiting]};
}

export function captureLayout(layout) {
    return {
        main: layout.main,
        focusRatio: layout.focusRatio,
        topRatio: layout.topRatio,
        references: [...layout.references],
        hidden: new Set(layout.hidden),
        swapSlots: copySlots(layout.swapSlots),
        placements: copySlots(layout.placements),
        lanes: layout.lanes && {
            focus: copyLane(layout.lanes.focus),
            reference: copyLane(layout.lanes.reference),
            ...(layout.lanes.pinned ? {pinned: copyLane(layout.lanes.pinned)} : {}),
        },
        ...(layout.pinCollapsed !== undefined ? {pinCollapsed: layout.pinCollapsed} : {}),
    };
}

function sameOrder(a, b) {
    return a.length === b.length && a.every((win, i) => win === b[i]);
}

function sameSlots(a, b) {
    if (!a || !b)
        return a === b;
    return sameOrder([...a.keys()], [...b.keys()]) && [...a].every(([win, slot]) =>
        slot.index === b.get(win).index && slot.count === b.get(win).count);
}

export function sameLayout(a, b) {
    if (!a || !b)
        return a === b;
    if (a.focusRatio !== b.focusRatio || a.topRatio !== b.topRatio ||
        a.pinCollapsed !== b.pinCollapsed ||
        a.main !== b.main || !sameOrder(a.references, b.references) ||
        !sameOrder([...a.hidden], [...b.hidden]) || !sameSlots(a.swapSlots, b.swapSlots) ||
        !sameSlots(a.placements, b.placements))
        return false;
    if (!a.lanes || !b.lanes)
        return a.lanes === b.lanes;
    const keys = a.lanes.pinned || b.lanes.pinned
        ? ['focus', 'reference', 'pinned']
        : ['focus', 'reference'];
    return keys.every(key =>
        Boolean(a.lanes[key]) === Boolean(b.lanes[key]) &&
        (!a.lanes[key] || (
            sameOrder(a.lanes[key].slots, b.lanes[key].slots) &&
            sameOrder(a.lanes[key].waiting, b.lanes[key].waiting)
        )));
}

// Caller supplies live windows from this workspace and monitor, excluding
// pinned or unmanaged windows. Geometry and actual activation stay in Shell.
export function restoreLayout(layout, snapshot, eligibleWindows) {
    const eligible = new Set(eligibleWindows);
    const live = win => eligible.has(win);
    const previouslyHidden = layout.hidden;
    layout.hidden = new Set([...snapshot.hidden].filter(live));
    layout.swapSlots = copySlots(snapshot.swapSlots, eligible);
    layout.placements = copySlots(snapshot.placements, eligible);
    layout.focusRatio = snapshot.focusRatio;
    layout.topRatio = snapshot.topRatio;
    layout.activateNext = null;
    layout.lanes = undefined;
    layout.keepMain = !snapshot.lanes;
    if (!snapshot.lanes) {
        layout.main = live(snapshot.main) ? snapshot.main : null;
        layout.references = snapshot.references.filter(live);
        return layout;
    }

    const {focus, reference} = snapshot.lanes;
    const unassigned = new Set(eligible);
    for (const lane of [focus, reference]) {
        for (const win of [...lane.slots, ...lane.waiting])
            unassigned.delete(win);
    }
    // A newcomer already parked by the extension won't emit another minimize
    // signal. Remember to unminimize it when the user stops Queue Layout.
    for (const win of unassigned) {
        if (previouslyHidden.has(win))
            layout.hidden.add(win);
    }
    function restoreLane(lane, newcomers = []) {
        const waiting = [...lane.waiting.filter(live), ...newcomers];
        // Null means intentionally parked. Only replace a window that left.
        const slots = lane.slots.map(win => win && !live(win) ? waiting.shift() ?? null : win);
        for (const win of slots)
            layout.hidden.delete(win);
        return {slots, waiting};
    }
    layout.lanes = {
        focus: restoreLane(focus, unassigned),
        reference: restoreLane(reference),
    };
    layout.main = layout.lanes.focus.slots[0];
    layout.references = layout.lanes.reference.slots.filter(Boolean);
    return layout;
}

// A named workspace may remember app roles across sessions. Never serialize
// window objects, nicknames, titles, frame contents or interruption notes.
export function rememberApps(lanes, identity) {
    const apps = lane => [...lane.slots, ...lane.waiting].filter(Boolean).map(identity).filter(Boolean);
    return {
        focus: apps(lanes.focus),
        reference: apps(lanes.reference),
        split: lanes.reference.slots.length === 2,
    };
}

export function recallApps(saved, windows, identity) {
    if (!Array.isArray(saved?.focus) || !Array.isArray(saved?.reference))
        return null;
    const remaining = [...windows];
    const match = names => {
        const selected = [];
        for (const name of names) {
            const i = remaining.findIndex(win => identity(win) === name);
            if (i >= 0)
                selected.push(remaining.splice(i, 1)[0]);
        }
        return selected;
    };
    const main = match(saved.focus);
    const refs = match(saved.reference);
    if (!main.length && !refs.length)
        return null;
    main.push(...remaining);
    const reference = {slots: [refs.shift() ?? null], waiting: refs};
    if (saved.split === true)
        reference.slots.push(refs.shift() ?? null);
    return {focus: {slots: [main.shift() ?? null], waiting: main}, reference};
}

// ── Platform-neutral 3-lane state engine (mirrors packages/hicks-queue-core) ─

export function toggleFocusRatioValue(currentRatio) {
    const ratio = currentRatio ?? DEFAULT_FOCUS_RATIO;
    return Math.abs(ratio - DEFAULT_FOCUS_RATIO) < 0.03 ? 0.5 : DEFAULT_FOCUS_RATIO;
}

export function createQueueState() {
    return {
        focus: {slots: [null], waiting: []},
        reference: {slots: [null], waiting: []},
        pinned: {slots: [null], waiting: []},
        pinCollapsed: false,
        focusRatio: DEFAULT_FOCUS_RATIO,
        topRatio: DEFAULT_TOP_RATIO,
        snapshots: [],
    };
}

function laneContains(lane, win) {
    return lane.slots.includes(win) || lane.waiting.includes(win);
}

function laneKeyFor(state, win) {
    if (laneContains(state.focus, win)) return 'focus';
    if (laneContains(state.reference, win)) return 'reference';
    if (laneContains(state.pinned, win)) return 'pinned';
    return null;
}

function showInPureLane(lane, win, preferred) {
    if (lane.slots.includes(win))
        return;
    lane.waiting = lane.waiting.filter(w => w !== win);
    const empty = lane.slots.indexOf(null);
    const index = preferred !== undefined && preferred !== null && preferred < lane.slots.length
        ? preferred
        : (empty >= 0 ? empty : 0);
    const displaced = lane.slots[index];
    if (displaced !== null && displaced !== undefined)
        lane.waiting.unshift(displaced);
    lane.slots[index] = win;
}

function removeFromPureLane(lane, win) {
    const idx = lane.slots.indexOf(win);
    if (idx >= 0)
        lane.slots[idx] = lane.waiting.shift() ?? null;
    lane.waiting = lane.waiting.filter(w => w !== win);
}

export function applyQueueOp(state, cmd) {
    switch (cmd.op) {
    case 'start': {
        state.focus = {slots: [null], waiting: []};
        state.reference = {slots: [null], waiting: []};
        state.focusRatio = DEFAULT_FOCUS_RATIO;
        state.topRatio = DEFAULT_TOP_RATIO;
        const visible = (cmd.visible ?? []).filter(w => !laneContains(state.pinned, w));
        if (cmd.active !== undefined && cmd.active !== null && visible.includes(cmd.active))
            showInPureLane(state.focus, cmd.active, 0);
        for (const w of visible) {
            if (!laneContains(state.focus, w) && !laneContains(state.reference, w))
                state.focus.waiting.push(w);
        }
        state.focus.slots[0] ??= state.focus.waiting.shift() ?? null;
        break;
    }
    case 'designate': {
        const {win, role, slot} = cmd;
        const target = role === 'focus' ? 'focus' : role === 'reference' ? 'reference' : 'pinned';
        const old = laneKeyFor(state, win);
        if (old && old !== target) {
            removeFromPureLane(state[old], win);
            if (old === 'pinned' && state.pinned.slots[0] === null)
                state.pinCollapsed = false;
        }
        showInPureLane(state[target], win, target === 'reference' ? slot : 0);
        if (target === 'pinned')
            state.pinCollapsed = false;
        break;
    }
    case 'minimize': {
        const key = laneKeyFor(state, cmd.win);
        if (!key) break;
        if (key === 'pinned') {
            if (state.pinned.slots[0] === cmd.win) {
                if (state.pinned.waiting.length > 0) {
                    const next = state.pinned.waiting.shift();
                    state.pinned.slots[0] = next;
                    state.pinned.waiting.push(cmd.win);
                    state.pinCollapsed = false;
                } else {
                    state.pinCollapsed = true;
                }
            }
            break;
        }
        const lane = state[key];
        const idx = lane.slots.indexOf(cmd.win);
        if (idx >= 0) {
            lane.slots[idx] = lane.waiting.shift() ?? null;
            lane.waiting.push(cmd.win);
        }
        break;
    }
    case 'unminimize': {
        const key = laneKeyFor(state, cmd.win);
        if (!key) break;
        if (key === 'pinned') {
            if (state.pinned.slots[0] === cmd.win)
                state.pinCollapsed = false;
            else if (state.pinned.waiting.includes(cmd.win)) {
                showInPureLane(state.pinned, cmd.win, 0);
                state.pinCollapsed = false;
            }
            break;
        }
        if (state[key].waiting.includes(cmd.win))
            showInPureLane(state[key], cmd.win);
        break;
    }
    case 'cycle': {
        const key = cmd.lane;
        const lane = state[key];
        if (!lane) break;
        if (key === 'pinned') {
            if (lane.slots[0] === null) break;
            if (lane.waiting.length === 0) {
                state.pinCollapsed = !state.pinCollapsed;
                break;
            }
            const next = lane.waiting.shift();
            lane.waiting.push(lane.slots[0]);
            lane.slots[0] = next;
            state.pinCollapsed = false;
            break;
        }
        if (lane.waiting.length === 0) break;
        const next = lane.waiting.shift();
        if (lane.slots[0] !== null)
            lane.waiting.push(lane.slots[0]);
        lane.slots[0] = next;
        break;
    }
    case 'swap': {
        const main = state.focus.slots[0];
        const idx = state.reference.slots.indexOf(cmd.win);
        if (main !== null && idx >= 0) {
            state.reference.slots[idx] = main;
            state.focus.slots[0] = cmd.win;
        }
        break;
    }
    case 'toggle_split': {
        if (state.reference.slots.length === 1) {
            state.reference.slots.push(state.reference.waiting.shift() ?? null);
        } else {
            const second = state.reference.slots.pop();
            if (second !== null && second !== undefined)
                state.reference.waiting.unshift(second);
        }
        break;
    }
    case 'toggle_ratio': {
        state.focusRatio = toggleFocusRatioValue(state.focusRatio);
        break;
    }
    case 'unpin': {
        removeFromPureLane(state.pinned, cmd.win);
        if (state.pinned.slots[0] === null)
            state.pinCollapsed = false;
        break;
    }
    case 'close': {
        removeFromPureLane(state.focus, cmd.win);
        removeFromPureLane(state.reference, cmd.win);
        removeFromPureLane(state.pinned, cmd.win);
        if (state.pinned.slots[0] === null)
            state.pinCollapsed = false;
        break;
    }
    case 'snapshot': {
        state.snapshots.push({
            focus: copyLane(state.focus),
            reference: copyLane(state.reference),
            pinned: copyLane(state.pinned),
            pinCollapsed: state.pinCollapsed,
            focusRatio: state.focusRatio,
            topRatio: state.topRatio,
        });
        break;
    }
    case 'undo': {
        const snap = state.snapshots.pop();
        if (!snap) break;
        const eligible = new Set(cmd.eligible ?? []);
        const livePins = new Set(cmd.pins ?? []);
        const restorePureLane = (lane, liveSet, newcomers = []) => {
            const waiting = [...lane.waiting.filter(w => liveSet.has(w)), ...newcomers];
            const slots = lane.slots.map(w => w !== null && !liveSet.has(w) ? waiting.shift() ?? null : w);
            return {slots, waiting};
        };
        const unassigned = [...eligible].filter(w =>
            !laneContains(snap.focus, w) && !laneContains(snap.reference, w));
        const extraPins = [...livePins].filter(w => !laneContains(snap.pinned, w));
        state.focus = restorePureLane(snap.focus, eligible, unassigned);
        state.reference = restorePureLane(snap.reference, eligible);
        state.pinned = restorePureLane(snap.pinned, livePins, extraPins);
        state.pinCollapsed = state.pinned.slots[0] !== null ? snap.pinCollapsed : false;
        state.focusRatio = snap.focusRatio;
        state.topRatio = snap.topRatio;
        break;
    }
    }
    return state;
}

export function computeQueueGeometry(state, workArea, sidebarPref = 400, actualSidebar = null, tabWidth = 28, gap = 8) {
    const right = workArea.x + workArea.width;
    let sidebar = null;
    let sidebarTab = null;
    let sidebarReserved = 0;
    const activePin = state.pinned.slots[0];
    if (activePin !== null) {
        if (state.pinCollapsed) {
            const tabH = 88;
            sidebarTab = {
                x: right - tabWidth,
                y: workArea.y + Math.round((workArea.height - tabH) / 2),
                width: tabWidth,
                height: tabH,
            };
            sidebarReserved = Math.min(workArea.width - 1, tabWidth + gap);
        } else {
            const preferred = Math.min(sidebarPref, Math.round(workArea.width * 0.25));
            const actual = Math.max(preferred, actualSidebar ?? preferred);
            sidebar = {win: activePin, rect: {x: right - actual, y: workArea.y, width: actual, height: workArea.height}};
            sidebarReserved = Math.min(workArea.width - 1, actual + gap);
        }
    }
    const queueArea = {
        x: workArea.x,
        y: workArea.y,
        width: Math.max(1, workArea.width - sidebarReserved),
        height: workArea.height,
    };
    const main = state.focus.slots[0];
    const refs = state.reference.slots.filter(w => w !== null);
    const left = main !== null && refs.length > 0 ? Math.round(queueArea.width * state.focusRatio) : 0;
    const focus = main !== null
        ? {win: main, rect: {x: queueArea.x, y: queueArea.y, width: left || queueArea.width, height: queueArea.height}}
        : null;
    const references = [];
    if (refs.length > 0) {
        const top = refs.length === 2 ? Math.round(queueArea.height * state.topRatio) : queueArea.height;
        references.push({win: refs[0], rect: {x: queueArea.x + left, y: queueArea.y, width: queueArea.width - left, height: top}});
        if (refs.length === 2)
            references.push({win: refs[1], rect: {x: queueArea.x + left, y: queueArea.y + top, width: queueArea.width - left, height: queueArea.height - top}});
    }
    return {queueArea, focus, references, sidebar, sidebarTab, sidebarReserved};
}

// An explicit folder must never fall through to an unrelated name or active workspace.
export function resolveWorkspace(entries, request) {
    if (request.folder)
        return entries.find(entry => entry.folder === request.folder);
    if (request.workspaceId)
        return entries.find(entry => entry.id === request.workspaceId);
    if (request.workspaceName)
        return entries.find(entry => entry.name.toLowerCase() === String(request.workspaceName).toLowerCase());
    return undefined;
}
