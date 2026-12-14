# @disclosures/workspace

Give the current task the largest pane. Keep one or two references beside it and leave a checklist pinned while the other panes change.

## Try the component

Load the browser module once. In this repository, serve the project root over HTTP and point a module script at `/packages/workspace/index.js`. A bundler can use `import '@disclosures/workspace'` from a workspace dependency. Registration requires a browser DOM, so load the module on the client if your app renders on a server.

```html
<script type="module" src="/packages/workspace/index.js"></script>
<disclosure-workspace>
  <article slot="focus">
    <label>Observation <textarea></textarea></label>
  </article>
  <article slot="reference">Selected event</article>
  <article slot="reference-secondary">Earlier event</article>
  <aside slot="pinned">
    <label><input type="checkbox"> Record the timestamp</label>
  </aside>
</disclosure-workspace>
```

Type an observation, check the box and choose **Swap**. Your text moves into Reference. The task stays put. **Split** reveals the second reference below the first. **Collapse** reduces Pinned to a rail that you can expand again. Narrow containers below 44rem stack the panes and keep the pin control horizontal.

## Integrate an existing app

Give each panel a `slot` on a direct child. Keep a `focus` child mounted. The other slots are optional. Split requires both reference slots. The workspace leaves child nodes where they are and switches their assigned roles. It makes no requests and stores nothing.

Keep your existing playback controls, notifications and global navigation outside the workspace. Pass your main display into Focus and a context panel or reorderable list into Reference. Attach a separate checklist to Pinned. A chart that caches its width should observe its own container for resize events.

| Control | Boolean attribute | Method | State key |
| --- | --- | --- | --- |
| Swap Focus with the first Reference | `swapped` | `swap()` | `swapped` |
| Show two references | `split` | `toggleSplit()` | `split` |
| Collapse the pinned tasks | `pin-collapsed` | `togglePin()` | `pinCollapsed` |

Use `element.state` to read these three preferences. Buttons and methods dispatch a bubbling `workspacechange` event with the new preferences in `event.detail`. An app that owns its layout can restore the attributes directly without triggering another change event.

```js
const workspace = document.querySelector('disclosure-workspace');
workspace.addEventListener('workspacechange', event => {
  console.log(event.detail);
});
workspace.toggleAttribute('split', true);
```

## Style the panes

Your app owns spacing and typography inside each slotted panel. Theme the frame through CSS variables on the host.

```css
disclosure-workspace {
  --workspace-bg: #10120f;
  --workspace-fg: #f5f4e7;
  --workspace-surface: #1a1c18;
  --workspace-line: #373b31;
  --workspace-muted: #bdc1b3;
  --workspace-accent: #ccff63;
  --workspace-reference-width: 31%;
  --workspace-pin-width: 22%;
  --workspace-gap: 0.625rem;
  --workspace-radius: 0.6rem;
}
disclosure-workspace > [slot] { padding: 1rem; }
```

Keep enough width for Focus after subtracting both side columns and gaps. Use CSS parts `panes`, `focus`, `reference`, `pinned` and `header` for more control.

## Verify locally

Run `pnpm --filter @disclosures/workspace test` from the repository root. In a browser, reach each button with Tab and activate it with Space or Enter. Try removing the secondary reference and check that the split control disappears.

MIT
