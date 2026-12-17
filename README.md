# Disclosures

<img src="packages/vanilla/hero.webp" alt="Two green alien eyes peeking through a tear" width="520">

**One thing at a time.** Free and open-source tools for progressive disclosure on the web, on the desktop and in technical writing.

Start with the work someone came to do. Keep their place when they open a detail, compare two things or step away. Make the way back obvious.

## Choose a tool

| I want to… | Start here | License |
| --- | --- | --- |
| Expand details and group related questions on a web page | [Web library](packages/core/README.md) · [Patterns](packages/vanilla/patterns.html) | MIT |
| Put source material, notes and a checklist in one workspace | [Workspace component](packages/workspace/README.md) | MIT |
| Keep desktop windows in predictable queues | [Hick’s Queue for GNOME](packages/hicks-queue-wm/README.md) · [Portable Rust/WASM Core](packages/hicks-queue-core/README.md) | GPL-2.0-or-later / MIT |
| Let people and agents find a procedure before reading it | [Field Guide](packages/field-guide/README.md) | MIT |

The [vanilla site](packages/vanilla/) and [documentation](site/src/content/docs/) demonstrate the tools. The [React example](packages/shadcn-disclosures/) is a separate design experiment.

## Try everything locally

Use Node.js 22 or 24, pnpm 9.15, Bash, zip and Python 3. The preview binds to your computer and serves only generated public files.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [the preview](http://127.0.0.1:8000/). Try the stargazing log, interview notes or bug report. Add a source to the draft, check a task, then choose **Swap** and **Split**. Switch examples and return to see your edits. Save a Markdown copy before reloading.

**Focus** holds the main task. **Reference** holds supporting material. **Pinned** keeps the next action in view. A waiting item can take a pane without disturbing the others. The web component exposes the roles and the desktop extension adds per-window queues.

## Give a reader just enough context

Each Field Guide file has a short JSON header and a Markdown procedure. Search the metadata, select an ID, then read the matching body.

```sh
pnpm --silent guide list notes
pnpm --silent guide show focus-workspace
```

No model or service is required. The static build emits the same index and separate procedure files for other applications.

## Build and contribute

- `pnpm test` exercises the web library, workspace, guide format and desktop history.
- `pnpm build` assembles the site, source download, guide index and docs in `dist/`.
- `pnpm check` runs the tests, builds the site and checks local links.
- [Contributing](CONTRIBUTING.md) explains what belongs here and what to verify.
- [Design notes](DESIGN.md) describe the original page system and the alien identity.

## Maintainer

[@watthem](https://github.com/watthem) · [support@matthewhendricks.net](mailto:support@matthewhendricks.net)

## Licensing

The project uses the [MIT license](LICENSE) except where a package specifies its own license. The [GNOME extension](packages/hicks-queue-wm/LICENSE) is GPL-2.0-or-later. The site bundles Space Grotesk with its font license. The original alien artwork is preserved in [hero.webp](packages/vanilla/hero.webp).
