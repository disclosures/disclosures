---
title: Build a focus workspace
description: Keep a source, notes and checklist together across layout changes.
---

[Open the notebook](/disclosures/#workspace). Select **Interview notes** and choose **Add to note**.
Choose **Swap** to read the transcript in the larger pane. Your draft keeps the quote and the checklist stays pinned. Use **Split** to reveal an earlier interview.

## Give each panel a role

Copy the [workspace module](/disclosures/workspace/index.js) into your browser project.
Register it once on the client, then use direct children with these slot names.

```html
<script type="module" src="./workspace/index.js"></script>
<disclosure-workspace>
  <label slot="focus">Notes <textarea></textarea></label>
  <section slot="reference">Transcript</section>
  <section slot="reference-secondary">Earlier interview</section>
  <aside slot="pinned">
    <label><input type="checkbox"> Add a quote</label>
  </aside>
</disclosure-workspace>
```

**Split** shows the second reference. **Collapse** leaves a small control for reopening
the pinned area. In narrow containers the panes stack vertically. The component leaves
the original DOM nodes mounted, including their inputs.

## Connect an existing notebook

Keep the document switcher and save button outside the component. Let the app own the draft, selection, tasks and layout preferences for each document.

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

Use Tab and Enter to swap, split and collapse. Confirm the draft, checked tasks and
keyboard focus survive each change. Check a narrow container and a wide one.
