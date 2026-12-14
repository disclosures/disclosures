# Disclosures design

The original alien drawing makes progressive disclosure visible. A pair of eyes gives a hint of what lies beyond the opening. Keep the original [artwork](packages/vanilla/hero.webp) byte-for-byte intact. Use [the flying saucer](packages/vanilla/mark.svg) for navigation and favicons. Its dome, wide hull and three portholes keep the silhouette recognizable at small sizes.

The homepage pairs Space Grotesk with a dark sky (`#080c0a`), starlight (`#f2f7ef`), signal green (`#acff85`), muted text (`#acb8ae`) and borders (`#2d3931`). Keep the artwork prominent at the entry point and the workspace quiet. The four tool links disclose one live example at a time.

The [homepage stylesheet](packages/vanilla/home.css) controls the landing page. The gallery uses the original shared stylesheet below.

## Original web pattern system

A portable, token-based dark-theme design system. No build tools required — link one CSS file and go.

---

## Quick Start

```html
<link rel="stylesheet" href="design/shared.css">
<body>
  <div class="container">Your content here</div>
</body>
```

That's it. Dark theme, centered layout, system font stack — all from one file.

---

## 1. Design Tokens

### Dark theme (default)

```css
:root {
  --page-bg: #0a0a0a;
  --page-fg: #f0f0f0;
  --page-muted: #999;
  --page-accent: #00ff88;
  --page-border: #333;
  --page-surface: #141414;
  --page-code-bg: #1a1a1a;
  --container-max-width: 700px;
}
```

### Light theme override

Add `class="light"` to `<html>` to activate:

```css
html.light {
  --page-bg: #fafafa;
  --page-fg: #111;
  --page-muted: #666;
  --page-accent: #059669;
  --page-border: #e0e0e0;
  --page-surface: #fff;
  --page-code-bg: #f0f0f0;
}
```

### Per-project overrides

Override tokens in a `<style>` block or project-specific CSS:

```css
/* Example: wider dashboard layout with blue accent */
:root {
  --container-max-width: 1000px;
  --page-accent: #3b82f6;
}
```

---

## 2. Component Catalog

### Nav

Sticky top navigation, horizontally scrollable on small screens.

```html
<nav class="nav">
  <div class="nav__inner">
    <a href="/" class="nav__brand">Brand</a>
    <a href="/page1">Page 1</a>
    <a href="/page2" class="active">Page 2</a>
    <a href="/docs" class="nav__docs">Docs</a>
  </div>
</nav>
```

- `.nav__brand` — accent-colored, bold, left-aligned
- `.nav__docs` — accent-colored, pushed right via `margin-left: auto`
- `.active` — highlights current page

### Container

Centered content area. Width controlled by `--container-max-width` token.

```html
<div class="container">
  <!-- page content -->
</div>
```

### Page Header

Badge + title + description pattern for sub-pages.

```html
<span class="page-badge">CATEGORY</span>
<h1 class="page-title">Page Title</h1>
<p class="page-desc">Brief description of this page.</p>
```

### Hero

Centered image + heading + subtext for landing pages.

```html
<div class="hero">
  <img class="hero__img" src="hero.webp" alt="..." width="1536" height="1024">
  <h1>Heading</h1>
  <p>Subtext description goes here.</p>
</div>
```

### Card / Card Grid

Responsive auto-fill grid of linked cards.

```html
<div class="card-grid">
  <a class="card" href="/page">
    <span class="card__tag">LABEL</span>
    <div class="card__title">Card Title</div>
    <div class="card__desc">Short description text.</div>
  </a>
  <!-- more cards... -->
</div>
```

- Grid auto-fills columns at `minmax(200px, 1fr)`
- Cards highlight border on hover

### Demo Section

Bordered section with header + body, for showcasing features or content blocks.

```html
<div class="demo-section">
  <div class="demo-section__header">
    <div class="demo-section__title">Section Title</div>
    <div class="demo-section__desc">Optional description.</div>
  </div>
  <div class="demo-section__body">
    <!-- content -->
  </div>
</div>
```

### Code Block

Monospace pre-formatted code display.

```html
<pre class="code-block">const x = 42;</pre>
```

### Info Box

Icon + text callout.

```html
<div class="info-box">
  <span class="info-box__icon">i</span>
  <span>Informational message here.</span>
</div>
```

### Button

Base button with primary variant.

```html
<button class="btn">Default</button>
<button class="btn btn--primary">Primary Action</button>
<button class="btn" disabled>Disabled</button>
```

---

## 3. Utility Classes

| Class | Effect |
|-------|--------|
| `.mt-1` / `.mt-2` / `.mt-3` | Margin top 0.5 / 1 / 1.5rem |
| `.mb-1` / `.mb-2` | Margin bottom 0.5 / 1rem |
| `.gap-1` / `.gap-2` | Gap 0.5 / 1rem |
| `.flex` | `display: flex` |
| `.items-center` | `align-items: center` |
| `.justify-between` | `justify-content: space-between` |
| `.text-sm` | `font-size: 0.875rem` |
| `.text-xs` | `font-size: 0.75rem` |
| `.text-muted` | `color: var(--page-muted)` |
| `.text-accent` | `color: var(--page-accent)` |
| `.font-mono` | `font-family: monospace` |
| `.font-bold` | `font-weight: 700` |

---

## 4. Page Templates

### Landing Page

Hero section followed by card grid.

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Project Name</title>
  <link rel="stylesheet" href="design/shared.css">
</head>
<body>
  <nav class="nav">
    <div class="nav__inner">
      <a href="/" class="nav__brand">Brand</a>
      <a href="/about">About</a>
    </div>
  </nav>
  <div class="container">
    <div class="hero">
      <h1>Project Name</h1>
      <p>One-line description.</p>
    </div>
    <div class="card-grid mt-3">
      <a class="card" href="/feature">
        <span class="card__tag">FEATURE</span>
        <div class="card__title">Feature Name</div>
        <div class="card__desc">Description.</div>
      </a>
    </div>
  </div>
</body>
</html>
```

### Sub-Page

Badge + title + description + demo sections.

```html
<div class="container">
  <span class="page-badge">CATEGORY</span>
  <h1 class="page-title">Sub-Page Title</h1>
  <p class="page-desc">What this page demonstrates.</p>

  <div class="demo-section">
    <div class="demo-section__header">
      <div class="demo-section__title">Feature</div>
    </div>
    <div class="demo-section__body">
      <!-- content -->
    </div>
  </div>
</div>
```

### Dashboard

Wider container with stat cards. Override `--container-max-width` for wider layouts.

```html
<html lang="en">
<head>
  <link rel="stylesheet" href="design/shared.css">
  <style>
    :root { --container-max-width: 1000px; }
    .stat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 1rem; }
    .stat-card { padding: 1.25rem; border: 1px solid var(--page-border); border-radius: 8px; background: var(--page-surface); }
    .stat-card__value { font-size: 1.5rem; font-weight: 700; color: var(--page-accent); }
    .stat-card__label { font-size: 0.8rem; color: var(--page-muted); margin-top: 0.25rem; }
  </style>
</head>
<body>
  <nav class="nav">
    <div class="nav__inner">
      <a href="/" class="nav__brand">Dashboard</a>
    </div>
  </nav>
  <div class="container">
    <h1 class="page-title">Overview</h1>
    <div class="stat-grid mt-2">
      <div class="stat-card">
        <div class="stat-card__value">42</div>
        <div class="stat-card__label">Active Items</div>
      </div>
    </div>
  </div>
</body>
</html>
```

### Jinja2 base.html (FastAPI)

Complete base template for FastAPI + Jinja2 projects.

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{% block title %}App{% endblock %}</title>
  <link rel="stylesheet" href="{{ url_for('static', path='design/shared.css') }}">
  {% block head %}{% endblock %}
</head>
<body>
  <nav class="nav">
    <div class="nav__inner">
      <a href="/" class="nav__brand">{% block brand %}App{% endblock %}</a>
      {% block nav_links %}{% endblock %}
    </div>
  </nav>
  <div class="container">
    {% block content %}{% endblock %}
  </div>
  {% block scripts %}{% endblock %}
</body>
</html>
```

---

## 5. Adoption Guide

### Vanilla HTML

Link `shared.css` directly. No build step.

```html
<link rel="stylesheet" href="design/shared.css">
```

### Jinja2 / FastAPI

1. Place `shared.css` in `static/design/shared.css`
2. Use the Jinja2 base template from Section 4
3. Override tokens in a `{% block head %}` style tag for project-specific tweaks

### Astro

```astro
---
// src/layouts/Base.astro
import '../styles/shared.css';
---
<html lang="en">
  <head><slot name="head" /></head>
  <body>
    <slot />
  </body>
</html>
```

Map design system classes directly — no wrapper components needed. Override tokens in a global `<style is:global>` block.

### React / Vite

```tsx
// main.tsx
import './design/shared.css';
```

Use `className` props directly: `<div className="container">`. For component libraries, create thin wrappers only if class composition becomes repetitive.

---

## 6. Customization

### What to override per project

Put project-specific token overrides in a `<style>` block or a project CSS file that loads **after** `shared.css`:

```css
/* project-specific overrides */
:root {
  --page-accent: #3b82f6;        /* blue instead of green */
  --container-max-width: 1000px;  /* wider for dashboards */
}
```

### What stays in shared.css

- Layout primitives (nav, container, card-grid)
- Component structure (card, demo-section, info-box, btn)
- Typography and spacing utilities
- Theme tokens (dark + light)

### What stays in project CSS

- Project-specific chrome (logos, custom headers)
- Domain components (deal tables, recipe cards, routine timelines)
- Token overrides (accent color, container width)
- Page-specific layouts not covered by templates
