// Keep the app's DOM nodes mounted. Only the Shadow DOM slot names change on swap.
const template = document.createElement('template');
template.innerHTML = `
<style>
  :host {
    display: block;
    min-width: 0;
    container: disclosure-workspace / inline-size;
    color: var(--workspace-fg, #f5f4e7);
    --_accent: var(--workspace-accent, #ccff63);
    --_line: var(--workspace-line, #373b31);
    --_muted: var(--workspace-muted, #bdc1b3);
  }
  [hidden], :host([hidden]) { display: none !important; }
  *, *::before, *::after { box-sizing: border-box; }
  .panes {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--_reference, ) var(--_pin, );
    gap: var(--workspace-gap, 0.625rem);
  }
  .with-reference { --_reference: var(--workspace-reference-width, 31%); }
  .with-pin { --_pin: var(--workspace-pin-width, 22%); }
  .with-pin.collapsed { --_pin: 2.85rem; }
  section {
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--workspace-bg, #10120f);
    border: 1px solid var(--_line);
    border-radius: var(--workspace-radius, 0.6rem);
    overflow: clip;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.125rem;
    padding: 0.3125rem 0.5rem 0.3125rem 0.875rem;
    min-height: 2.75rem;
    border-bottom: 1px solid var(--_line);
    background: var(--workspace-surface, #1a1c18);
  }
  .role {
    font: 600 0.7rem/1.3 ui-monospace, monospace;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--_muted);
  }
  #focus-label { color: var(--_accent); }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.375rem;
    padding: 0.375rem 0.5rem;
    min-height: 2rem;
    font: 500 0.8125rem/1.1 system-ui, sans-serif;
    color: inherit;
    background: transparent;
    border: 1px solid var(--_line);
    border-radius: 0.375rem;
    cursor: pointer;
  }
  button:hover, button:focus-visible { color: var(--_accent); border-color: currentColor; }
  button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
  svg { width: 1em; height: 1em; fill: none; stroke: currentColor; stroke-width: 1.5; }
  slot { display: block; min-width: 0; flex: 1; overflow-wrap: anywhere; }
  #secondary { border-top: 1px solid var(--_line); }
  .collapsed .sidebar header { border-bottom: none; }
  @container disclosure-workspace (min-width: 44rem) {
    .collapsed .sidebar header {
      flex-direction: column;
      flex: 1;
      justify-content: start;
      padding: 0.375rem 0;
      gap: 1rem;
    }
    .collapsed #pin-label { writing-mode: vertical-rl; order: 1; }
    .collapsed #pin { padding: 0; width: 2rem; }
    .collapsed #pin-text {
      position: absolute;
      clip-path: inset(50%);
      width: 1px;
      height: 1px;
      overflow: hidden;
    }
    .collapsed #pin svg { transform: rotate(180deg); }
  }
  @container disclosure-workspace (44rem <= width < 52rem) {
    .panes:not(.collapsed) #pin svg { display: none; }
    .sidebar header { padding-inline: 0.375rem; }
    #pin { padding-inline: 0.375rem; }
  }
  @container disclosure-workspace (width < 44rem) {
    .panes { grid-template-columns: minmax(0, 1fr); }
    button { min-height: 2.5rem; }
    #pin svg { transform: rotate(-90deg); }
    .collapsed #pin svg { transform: rotate(90deg); }
  }
</style>
<div class="panes" part="panes">
  <section part="focus" aria-labelledby="focus-label">
    <header part="header">
      <span class="role" id="focus-label">Focus</span>
      <button type="button" id="swap" aria-label="Swap Focus and Reference" aria-pressed="false">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h12m-3-3 3 3-3 3M14 11H2m3 3-3-3 3-3"/></svg>
        Swap
      </button>
    </header>
    <slot id="main" name="focus"></slot>
  </section>
  <section part="reference" id="side" aria-labelledby="reference-label">
    <header part="header">
      <span class="role" id="reference-label">Reference</span>
      <button type="button" id="split" aria-controls="secondary" aria-expanded="false">
        <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M2 8h12"/></svg>
        <span id="split-text">Split</span>
      </button>
    </header>
    <slot id="primary" name="reference"></slot>
    <slot id="secondary" name="reference-secondary" hidden></slot>
  </section>
  <section class="sidebar" part="pinned" id="sidebar" aria-labelledby="pin-label">
    <header part="header">
      <span class="role" id="pin-label">Pinned</span>
      <button type="button" id="pin" aria-controls="tasks" aria-expanded="true">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3l5 5-5 5"/></svg>
        <span id="pin-text">Collapse</span>
      </button>
    </header>
    <slot id="tasks" name="pinned"></slot>
  </section>
</div>`;

export class DisclosureWorkspace extends HTMLElement {
	static observedAttributes = ['swapped', 'split', 'pin-collapsed'];

	constructor() {
		super();
		const root = this.attachShadow({ mode: 'open' });
		root.append(template.content.cloneNode(true));
		root.getElementById('swap').addEventListener('click', () => this.swap());
		root.getElementById('split').addEventListener('click', () => this.toggleSplit());
		root.getElementById('pin').addEventListener('click', () => this.togglePin());
		root.addEventListener('slotchange', () => this.#render());
	}

	connectedCallback() {
		this.#render();
	}

	attributeChangedCallback() {
		this.#render();
	}

	get state() {
		return {
			swapped: this.hasAttribute('swapped'),
			split: this.hasAttribute('split'),
			pinCollapsed: this.hasAttribute('pin-collapsed'),
		};
	}

	swap() {
		this.#toggle('swapped');
	}

	toggleSplit() {
		this.#toggle('split');
	}

	togglePin() {
		this.#toggle('pin-collapsed');
	}

	#toggle(attribute) {
		this.toggleAttribute(attribute);
		this.dispatchEvent(
			new CustomEvent('workspacechange', {
				bubbles: true,
				composed: true,
				detail: this.state,
			}),
		);
	}

	#render() {
		const root = this.shadowRoot;
		const byId = (id) => root.getElementById(id);
		const slots = new Set(Array.from(this.children, (child) => child.slot));
		const hasReference = slots.has('reference');
		const hasSecondary = hasReference && slots.has('reference-secondary');
		const hasPin = slots.has('pinned');
		const canSwap = hasReference && slots.has('focus');
		const state = this.state;
		const swapped = canSwap && state.swapped;
		const split = hasSecondary && state.split;
		const collapsed = hasPin && state.pinCollapsed;

		const panes = root.querySelector('.panes');
		panes.classList.toggle('with-reference', hasReference);
		panes.classList.toggle('with-pin', hasPin);
		panes.classList.toggle('collapsed', collapsed);
		byId('side').hidden = !hasReference;
		byId('sidebar').hidden = !hasPin;
		byId('swap').hidden = !canSwap;
		byId('swap').setAttribute('aria-pressed', String(swapped));
		byId('main').name = swapped ? 'reference' : 'focus';
		byId('primary').name = swapped ? 'focus' : 'reference';

		byId('split').hidden = !hasSecondary;
		byId('secondary').hidden = !split;
		byId('split').setAttribute('aria-expanded', String(split));
		byId('split-text').textContent = split ? 'Merge' : 'Split';
		byId('tasks').hidden = collapsed;
		byId('pin').setAttribute('aria-expanded', String(!collapsed));
		byId('pin-text').textContent = collapsed ? 'Expand' : 'Collapse';
	}
}

if (!customElements.get('disclosure-workspace')) {
	customElements.define('disclosure-workspace', DisclosureWorkspace);
}
