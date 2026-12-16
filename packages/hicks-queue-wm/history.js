// Session-only snapshots. Copy every mutable container, but keep Meta.Window
// identities intact so two terminals with identical titles remain distinct.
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
        },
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
        a.main !== b.main || !sameOrder(a.references, b.references) ||
        !sameOrder([...a.hidden], [...b.hidden]) || !sameSlots(a.swapSlots, b.swapSlots) ||
        !sameSlots(a.placements, b.placements))
        return false;
    if (!a.lanes || !b.lanes)
        return a.lanes === b.lanes;
    return ['focus', 'reference'].every(key =>
        sameOrder(a.lanes[key].slots, b.lanes[key].slots) &&
        sameOrder(a.lanes[key].waiting, b.lanes[key].waiting));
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
