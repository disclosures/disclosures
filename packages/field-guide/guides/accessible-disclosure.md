---
{
  "id": "accessible-disclosure",
  "title": "Add a keyboard-friendly disclosure",
  "summary": "Use a native HTML disclosure when a reader can finish a task without opening the supporting details.",
  "tags": ["web", "html", "accessibility", "keyboard", "details"]
}
---

# Add a keyboard-friendly disclosure

Keep the next action and any required warnings visible. Put optional context inside a `<details>` element.

1. Write a `<summary>` that names the hidden information.
2. Put the explanation after the summary. The browser handles opening and closing.
3. Keep the keyboard focus indicator visible when styling the summary.

```html
<p>Choose a workspace to start your session.</p>
<details>
  <summary>What does a workspace remember?</summary>
  <p>It remembers which panels belong together and where to put them.</p>
</details>
```

## Check the result

Tab to the summary. Press Enter to open it, then Space to close it. Confirm the focus indicator stays on the summary. Try again with JavaScript disabled.
