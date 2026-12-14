---
title: Build a focus workspace
description: Keep a replay, notes and checklist together across layout changes.
---

[Open the replay demo](/#workspace). Pause the chart, type a note, then choose **Swap**.
The note gets more space. The chart stays on the same frame and the checklist stays pinned.

## Give each panel a role

Copy the [workspace module](/workspace/index.js) into your browser project.
Register it once on the client, then use direct children with these slot names.

```html
<script type="module" src="./workspace/index.js"></script>
<disclosure-workspace>
  <section slot="focus">Your replay chart</section>
  <label slot="reference">Notes <textarea></textarea></label>
  <section slot="reference-secondary">Saved events</section>
  <aside slot="pinned">
    <label><input type="checkbox"> Record the timestamp</label>
  </aside>
</disclosure-workspace>
```

**Split** shows the second reference. **Collapse** leaves a small control for reopening
the pinned area. In narrow containers the panes stack vertically. The component leaves
the original DOM nodes mounted, including their inputs.

## Connect an existing replay

Keep the timeline and global status outside the component. Give the app ownership of
its time, selection, annotations and layout preferences. Use a resize observer on the
chart container if the chart needs explicit dimensions.

```js
const desk = document.querySelector('disclosure-workspace');
desk.addEventListener('workspacechange', event => {
  const { swapped, split, pinCollapsed } = event.detail;
  // Save these preferences with the host app's layout.
});
desk.toggleAttribute('split', true);
```

Call `swap()`, `toggleSplit()` or `togglePin()` for app commands.
Restore preferences through the boolean attributes `swapped`, `split` and `pin-collapsed`.
Attribute restoration does not emit another change event.

## Check your integration

Use Tab and Enter to swap, split and collapse. Confirm the time, note, checked tasks and
keyboard focus survive each change. Check a narrow container and a wide one.
