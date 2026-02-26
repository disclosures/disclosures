# Hick's Queue Window Manager

A GNOME Shell extension that applies the [Hick's Law](https://en.wikipedia.org/wiki/Hick%27s_law) accordion pattern to your desktop. Set a window capacity, and when you exceed it, the oldest window gets minimized automatically.

> You have 4 slots. Focus a 5th window? The oldest one gets minimized.

## Why

You're deep in a task with Firefox, VS Code, a terminal, and Slack visible. You open Nautilus to grab a file. Now you have 5 windows fighting for space. You alt-tab, manually minimize something, lose your place. Repeat 40 times a day.

This extension fixes that by maintaining a FIFO queue of your visible windows. The panel indicator shows `⧉ 3/4` so you always know your queue depth.

## Install

```bash
git clone https://github.com/watthem/disclosures.git
cd disclosures/packages/hicks-queue-wm
chmod +x install.sh
./install.sh install
```

Then log out and back in (Wayland) or Alt+F2 → `r` (X11), and enable:

```bash
gnome-extensions enable hicks-queue-wm@westmark.dev
```

## Settings

Open via Extension Manager, GNOME Extensions app, or:

```bash
gnome-extensions prefs hicks-queue-wm@westmark.dev
```

| Setting | Default | Description |
|---|---|---|
| Window Capacity | `4` | Max visible windows per workspace |
| Per-Monitor Queues | `false` | Separate queue per monitor |
| Panel Indicator | `true` | Show `⧉ 3/4` in the top bar |
| Eviction Notifications | `false` | Notify when a window is auto-minimized |
| Ignored Applications | `Gnome-screenshot, Gnome-calculator, Settings, gjs` | WM_CLASS values exempt from the queue |

## How it works

The extension is a direct translation of the accordion disclosure pattern to window management:

| Accordion | Window Manager |
|---|---|
| `<details>` panel | Application window |
| Panel is open | Window is visible |
| Panel is closed | Window is minimized |
| `windowSize` limit | Window Capacity setting |
| FIFO eviction | Auto-minimize oldest |
| "Cooling" hint | Panel shows next-to-evict |

Re-focusing a window already in the queue just moves it to the back — no eviction. The "cooling" window (index 0, longest since focused) is always next to go.

## Dev workflow

```bash
./install.sh install    # Copy files + compile schemas
./install.sh test       # Install + enable + restart shell
./install.sh log        # Tail journal for [HicksQueue] messages
./install.sh pack       # Create .zip for distribution
./install.sh uninstall  # Remove completely
```

## Requirements

- GNOME Shell 46 (Ubuntu 24.04 LTS)
- Wayland or X11

## Part of Disclosures

This extension is part of [@disclosures](https://github.com/watthem/disclosures), a collection of progressive disclosure components. It proves the pattern works beyond the web — the same FIFO queue logic that manages accordion panels can manage your desktop windows.

## License

GPL-2.0-or-later
