#!/usr/bin/env node
/**
 * Hick's Queue MCP Server (zero external dependencies, JSON-RPC 2.0 over stdio).
 *
 * Lets Antigravity (AGY), Codex, Claude Code, and other MCP clients inspect
 * current desktop queues, suggest Hick's Law 3-lane layouts for a task,
 * apply/setup working layouts, and save workspace arrangements or interruption
 * checkpoints.
 *
 * Backends:
 *  1. Live GNOME Shell session D-Bus (org.disclosures.HicksQueue1) when active.
 *  2. Portable state backend backed by the shared Hick's Queue core engine and
 *     local JSON storage ($HICKS_QUEUE_STATE_DIR or $XDG_CONFIG_HOME/hicks-queue).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
	applyQueueOp,
	computeQueueGeometry,
	createQueueState,
	resolveWorkspace,
} from '../hicks-queue-wm/history.js';

const SERVER_INFO = {
	name: 'hicks-queue-mcp',
	version: '0.1.0',
};
const PROTOCOL_VERSION = '2024-11-05';
const DBUS_DEST = 'org.gnome.Shell';
const DBUS_PATH = '/org/gnome/Shell/Extensions/HicksQueue';
const DBUS_METHOD = 'org.disclosures.HicksQueue1.AgentCall';

// ── GVariant tuple parser for gdbus output ───────────────────────────────────

export function parseGdbusTuple(raw) {
	const text = String(raw ?? '').trim();
	// gdbus formats a single string return as: ('{...}',)
	const match = text.match(/^\(\s*(['"])([\s\S]*)\1\s*,\s*\)$/);
	if (!match) return null;
	// Decode GVariant escapes once, leaving JSON's own escapes intact.
	const inner = match[2].replace(
		/\\([\\'"nrt])/g,
		(_, c) => ({ n: '\n', r: '\r', t: '\t' })[c] ?? c,
	);
	try {
		return JSON.parse(inner);
	} catch {
		return null;
	}
}

// ── Task-to-Layout Progressive Disclosure Planner ────────────────────────────

function inspectFolder(folder) {
	const info = {
		exists: false,
		name: folder ? basename(folder) : '',
		hasCode: false,
		hasDocs: false,
		hasCodeWorkspace: false,
	};
	if (!folder || !existsSync(folder)) return info;
	info.exists = true;
	try {
		const entries = readdirSync(folder);
		info.hasCodeWorkspace = entries.some((e) => e.endsWith('.code-workspace'));
		info.hasCode = entries.some((e) =>
			['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod', 'Makefile', 'src'].includes(e),
		);
		info.hasDocs = entries.some((e) =>
			['docs', 'site', 'content', 'README.md', 'notes'].includes(e),
		);
	} catch {
		// Unreadable folder: keep basic metadata only.
	}
	return info;
}

// Apps a task can name, in the order the backend matches them (substring of a window identity).
const APP_MENTIONS = [
	[
		'chrome',
		/\b(google docs?|gdocs?|google sheets?|spreadsheet|browser|chrome|web ?page|website)\b/,
		/chrome/,
	],
	['obsidian', /\b(obsidian|vault notes?|vault)\b/, /obsidian/],
	['terminal', /\b(terminal|shell|console|tmux|fleet)\b/, /terminal|ptyxis/],
	['code', /\b(vs ?code|editor|ide)\b/, /(^|[^a-z])code([^a-z]|$)|visualstudio/],
	['claude', /\b(claude|chat)\b/, /claude/],
	['chatgpt', /\b(chatgpt|codex)\b/, /chatgpt/],
	['todoist', /\b(todoist|checklist|todo list)\b/, /todoist/],
	['nautilus', /\b(file manager|nautilus)\b/, /nautilus/],
];
const APP_OPEN_PATTERN = new Map(APP_MENTIONS.map(([app, , open]) => [app, open]));

/** Apps the task names, in order, each tagged when its clause says "pinned". */
function mentionedApps(task) {
	const found = [];
	for (const clause of String(task)
		.toLowerCase()
		.split(/[,;]|\band\b|\./)) {
		const pinned = /\bpin(ned)?\b/.test(clause);
		const hits = APP_MENTIONS.map(([app, pattern]) => ({ app, at: clause.search(pattern) }))
			.filter(({ at }) => at >= 0)
			.sort((a, b) => a.at - b.at);
		for (const { app } of hits) {
			if (!found.some((f) => f.app === app)) found.push({ app, pinned });
		}
	}
	return found;
}

export function suggestLayoutForTask({
	task = '',
	folder = '',
	openWindows,
	namedWorkspaces = [],
	preferSplit,
} = {}) {
	const lower = String(task).toLowerCase();
	const folderInfo = inspectFolder(folder);

	// Only a saved workspace for this very folder may be reused. A name that merely appears
	// in the task text is a hint, never a target: applying it would rewrite that workspace.
	const savedMatch = (folder && namedWorkspaces.find((w) => w.folder === folder)) || null;
	const mentionedWorkspace = !savedMatch
		? (namedWorkspaces.find((w) => w.name && lower.includes(w.name.toLowerCase())) ?? null)
		: null;

	const isDebug =
		/\b(debug|bug|fix|failing|test|error|crash|trace|log|inspect|profile|perf|refactor)\b/.test(
			lower,
		);
	const isWriteResearch =
		/\b(write|draft|doc|docs|guide|blog|essay|research|notes|outreach|proposal|email|readme|copy)\b/.test(
			lower,
		);
	const isCompare = /\b(compare|review|diff|audit|pr|side[- ]by[- ]side|two|both)\b/.test(lower);
	const isTriage =
		/\b(invoice|receipt|file|folder|triage|inbox|schedule|calendar|grocery|baseline|budget|plan)\b/.test(
			lower,
		);
	const isDev =
		isDebug ||
		folderInfo.hasCode ||
		/\b(code|build|implement|feature|api|component|extension|rust|wasm|mcp|cli)\b/.test(lower);

	let archetype = 'development';
	let preset = 'Editor & Terminal';
	let focus = {
		app: 'code',
		label: 'VS Code',
		reason: 'Primary editing surface gets the largest lane.',
	};
	let reference = {
		apps: ['terminal'],
		split: Boolean(preferSplit ?? false),
		focusRatio: 2 / 3,
		reason: 'Keep command output and test runs visible beside the editor.',
	};
	let pinned = {
		apps: ['todoist'],
		queueBehavior: 'Single pinned checklist; minimize collapses to edge tab.',
		reason: 'Keep the active task list persistent without crowding Focus or Reference.',
	};

	if (isTriage && !isDev) {
		archetype = 'operations-triage';
		preset = 'Research & Notes';
		focus = {
			app: 'chrome',
			label: 'Browser',
			reason: 'Keep the primary web app or sheet in Focus.',
		};
		reference = {
			apps: ['obsidian'],
			split: Boolean(preferSplit ?? false),
			focusRatio: 2 / 3,
			reason: 'Keep notes or instructions in Reference.',
		};
		pinned = {
			apps: ['nautilus', 'calendar', 'todoist'],
			queueBehavior:
				'Multiple pinned items form a Sidebar Pin Queue: minimize the active pin or press Super+Shift+S to advance to the next pinned folder/tool.',
			reason: 'Cycle through folders, schedule, and checklist in one predictable sidebar rail.',
		};
	} else if (isWriteResearch && !isDebug) {
		archetype = isCompare ? 'review-comparison' : 'writing-research';
		preset = 'Research & Notes';
		focus = {
			app: folderInfo.hasCode ? 'code' : 'obsidian',
			label: folderInfo.hasCode ? 'VS Code' : 'Obsidian',
			reason: 'Keep your draft in Focus so edits stay undisturbed while sources rotate.',
		};
		reference = {
			apps: isCompare ? ['chrome', 'obsidian'] : ['chrome'],
			split: Boolean(preferSplit ?? isCompare),
			focusRatio: isCompare ? 0.5 : 2 / 3,
			reason: isCompare
				? 'Split Reference at 50/50 to compare two sources side by side.'
				: 'Hold source material in Reference; minimize to advance to the next source.',
		};
		pinned = {
			apps: ['todoist'],
			queueBehavior: 'Keep checklist pinned in the sidebar across workspace switches.',
			reason: 'Track remaining writing or outreach steps without switching windows.',
		};
	} else if (isDebug || isCompare) {
		archetype = isDebug ? 'debugging' : 'review-comparison';
		preset = 'Matchstick Dev';
		focus = {
			app: 'code',
			label: 'VS Code',
			reason: 'Keep source code in Focus.',
		};
		reference = {
			apps: ['terminal', 'chrome'],
			split: Boolean(preferSplit ?? true),
			focusRatio: isCompare ? 0.5 : 2 / 3,
			reason: 'Split Reference between live terminal tests/logs (top) and browser/docs (bottom).',
		};
		pinned = {
			apps: ['todoist', 'obsidian'],
			queueBehavior:
				'Queue Todoist and Obsidian notes in the pinned sidebar; minimize or press Super+Shift+S to rotate between checklist and scratchpad.',
			reason: 'Keep repro checklist and notes one toggle away without losing Focus or Reference.',
		};
	}

	// Prefer remembered queue when the folder matches a saved named workspace.
	if (savedMatch?.queue) {
		const q = savedMatch.queue;
		if (q.focus?.length) {
			focus = {
				app: q.focus[0],
				label: q.focus[0],
				reason: `Restored from saved workspace "${savedMatch.name}".`,
			};
		}
		if (q.reference?.length) {
			reference = {
				apps: q.reference.slice(0, q.split ? 2 : 1),
				split: Boolean(q.split),
				focusRatio: 2 / 3,
				reason: `Restored from saved workspace "${savedMatch.name}".`,
			};
		}
		preset = savedMatch.preset || preset;
	}

	const openAppList = (openWindows ?? []).map((w) => w.app).filter(Boolean);
	const match = (app) =>
		openWindows?.find((w) => {
			const id = String(w.app ?? '').toLowerCase();
			return APP_OPEN_PATTERN.get(app)?.test(id) ?? id.includes(app.toLowerCase());
		});
	// An omitted inventory allows offline planning. An empty live desktop has no targets.
	const isOpen = (app) => !openWindows || Boolean(match(app));
	const named = mentionedApps(task).filter((m) => isOpen(m.app));
	const lanes = named.filter((m) => !m.pinned).map((m) => m.app);
	const pins = named.filter((m) => m.pinned).map((m) => m.app);
	if (lanes.length) {
		focus = { app: lanes[0], label: lanes[0], reason: 'First app named in the task.' };
		const refs = lanes.slice(1, 3);
		const split = refs.length === 2 && preferSplit !== false;
		reference = {
			...reference,
			apps: split ? refs : refs.slice(0, 1),
			split,
			reason: refs.length ? 'Supporting apps named in the task.' : 'No supporting app requested.',
		};
	} else if (!isOpen(focus.app) || pins.includes(focus.app)) {
		const app = [...reference.apps, ...openAppList].find(
			(a) => isOpen(a) && !pins.some((pin) => match(pin) === match(a)),
		);
		focus = app ? { app, label: app, reason: 'Available window on this desktop.' } : null;
	}
	if (named.length) pinned = { ...pinned, apps: pins, reason: 'Apps requested as pins.' };

	const designations = [];
	const taken = new Set();
	function add(app, role) {
		const win = match(app);
		const key = win?.app.toLowerCase() ?? app.toLowerCase();
		if (!isOpen(app) || taken.has(key)) return false;
		taken.add(key);
		designations.push({ app, role, ...(win?.id != null ? { windowId: win.id } : {}) });
		return true;
	}
	if (focus) add(focus.app, 'focus');
	const reserved = pins.map(match).filter(Boolean);
	reference = {
		...reference,
		apps: reference.apps.filter((app) => !reserved.includes(match(app)) && add(app, 'reference')),
	};
	pinned = { ...pinned, apps: pinned.apps.filter((app) => add(app, 'pinned')) };
	if (reference.apps.length < 2) reference.split = false;
	if (reference.split) {
		let slot = 0;
		for (const spec of designations) if (spec.role === 'reference') spec.slot = slot++;
	}

	// Never reuse another saved workspace's name: apply_layout would attach to it and overwrite it.
	const takenNames = new Set(namedWorkspaces.map((w) => String(w.name ?? '').toLowerCase()));
	let workspaceName =
		savedMatch?.name || folderInfo.name || task.trim().slice(0, 32) || 'Working Layout';
	if (!savedMatch) {
		const base = workspaceName;
		for (let n = 2; takenNames.has(workspaceName.toLowerCase()); n += 1)
			workspaceName = `${base}-${n}`;
	}

	return {
		task,
		archetype,
		matchedWorkspace: savedMatch
			? { id: savedMatch.id, name: savedMatch.name, folder: savedMatch.folder }
			: null,
		...(mentionedWorkspace
			? {
					mentionedWorkspace: {
						name: mentionedWorkspace.name,
						note: 'Named in the task but not applied: its folder differs.',
					},
				}
			: {}),
		folder: folder ? { path: folder, ...folderInfo } : null,
		hicksLawRationale:
			'One primary window in Focus, at most two supporting panes in Reference, and persistent tools queued in the Pinned sidebar.',
		recommendation: {
			preset,
			focus,
			reference,
			pinned,
		},
		openAppsDetected: openAppList,
		applyArgs: {
			...(folder ? { folder, workspaceName } : {}),
			focusRatio: reference.focusRatio,
			splitReference: reference.split,
			designations,
			rememberForWorkspace: Boolean(folder),
		},
	};
}

/** Preview of apply_layout: which window fills each lane and which saved workspace would be written. */
export function planApplyLayout(req = {}, state = {}) {
	const windows = state.windows ?? [];
	const used = new Set();
	const find = (spec) => {
		const free = windows.filter((w) => !used.has(w.id));
		if (spec.windowId !== undefined && spec.windowId !== null) {
			const exact = free.find((w) => String(w.id) === String(spec.windowId));
			return exact ?? null;
		}
		if (typeof spec.app === 'string' && spec.app.trim()) {
			const needle = spec.app.trim().toLowerCase();
			return (
				free.find((w) =>
					String(w.app ?? '')
						.toLowerCase()
						.split(/\s+/)
						.includes(needle),
				) ??
				free.find((w) => `${w.app ?? ''} ${w.nickname ?? ''}`.toLowerCase().includes(needle)) ??
				null
			);
		}
		return null;
	};
	const specs = Array.isArray(req.designations) ? req.designations : [];
	const ordered = [
		...specs.filter((d) => d?.role === 'focus' || d?.role === 'reference'),
		...specs.filter((d) => d?.role === 'pinned').reverse(),
	];
	const moves = [];
	const unmatched = [];
	for (const spec of ordered) {
		const win = find(spec);
		if (!win) {
			if (state.backend === 'portable-core' && spec.app) {
				moves.push({ app: spec.app, from: null, to: spec.role, create: true });
				continue;
			}
			unmatched.push(spec);
			continue;
		}
		used.add(win.id);
		moves.push({
			windowId: win.id,
			app: win.app,
			from: win.role ?? null,
			to: spec.role,
			...(Number.isInteger(spec.slot) ? { slot: spec.slot } : {}),
		});
	}
	const saved = state.namedWorkspaces ?? [];
	const live = state.backend === 'gnome-dbus';
	const explicit = req.folder || req.workspaceName || req.workspaceId;
	const target =
		resolveWorkspace(saved, req) ??
		(live && !explicit && req.rememberForWorkspace ? state.currentWorkspace?.namedWorkspace : null);
	const canCreate = live
		? req.folder &&
			isAbsolute(req.folder) &&
			statSync(req.folder, { throwIfNoEntry: false })?.isDirectory()
		: req.folder || req.workspaceName;
	const workspace = target
		? {
				effect: req.rememberForWorkspace ? 'attach and overwrite remembered queue' : 'attach',
				name: target.name,
				folder: target.folder,
			}
		: canCreate
			? {
					effect: 'create',
					name: req.workspaceName || basename(req.folder),
					folder: req.folder ?? '',
				}
			: { effect: 'none' };
	return {
		ok: true,
		dryRun: true,
		changesApplied: false,
		plan: {
			workspace,
			...(live && !state.folderScopedWorkspaces
				? {
						warning:
							'Older GNOME bridge. Reload the updated extension before saving or applying a named workspace.',
					}
				: {}),
			...(typeof req.splitReference === 'boolean' ? { splitReference: req.splitReference } : {}),
			...(typeof req.focusRatio === 'number' ? { focusRatio: req.focusRatio } : {}),
			moves,
			unmatched,
		},
	};
}

// ── Portable Fallback Backend (Headless / Non-GNOME / Windows / macOS) ───────

function defaultStateDir() {
	if (process.env.HICKS_QUEUE_STATE_DIR) return process.env.HICKS_QUEUE_STATE_DIR;
	const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
	return join(xdg, 'hicks-queue');
}

export function createPortableBackend(stateDir = defaultStateDir()) {
	const filePath = join(stateDir, 'mcp-workspaces.json');

	const loadStore = () => {
		try {
			if (existsSync(filePath)) {
				const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
				if (parsed && typeof parsed === 'object') return parsed;
			}
		} catch {
			// Corrupt or missing state file: initialize fresh.
		}
		return {
			mode: 'queue',
			currentWorkspaceId: null,
			namedWorkspaces: [],
			checkpoint: null,
			windows: [],
			nextWindowId: 1,
			engine: createQueueState(),
		};
	};

	const saveStore = (store) => {
		mkdirSync(stateDir, { recursive: true, mode: 0o700 });
		writeFileSync(filePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
	};

	const ensureWindow = (store, spec) => {
		if (spec.windowId !== undefined && spec.windowId !== null) {
			const existing = store.windows.find((w) => String(w.id) === String(spec.windowId));
			if (existing) return existing;
		}
		const app = String(spec.app ?? 'window').toLowerCase();
		const byApp = store.windows.find((w) => w.app === app);
		if (byApp) return byApp;
		const win = { id: store.nextWindowId++, app, nickname: spec.nickname ?? null };
		store.windows.push(win);
		return win;
	};

	const formatState = (store) => {
		const eng = store.engine;
		const roleOf = (id) => {
			if (eng.focus.slots.includes(id) || eng.focus.waiting.includes(id)) return 'focus';
			if (eng.reference.slots.includes(id) || eng.reference.waiting.includes(id))
				return 'reference';
			if (eng.pinned.slots.includes(id) || eng.pinned.waiting.includes(id)) return 'pinned';
			return null;
		};
		const laneStateOf = (id, role) => {
			if (!role) return { laneState: 'unassigned', slot: null };
			const lane = eng[role];
			const s = lane.slots.indexOf(id);
			if (s >= 0) {
				return {
					laneState: role === 'pinned' && eng.pinCollapsed ? 'collapsed' : 'active',
					slot: s,
				};
			}
			return { laneState: 'waiting', slot: lane.waiting.indexOf(id) };
		};
		const activeWs = store.namedWorkspaces.find((w) => w.id === store.currentWorkspaceId) ?? null;
		const geometry = computeQueueGeometry(eng, { x: 0, y: 0, width: 1440, height: 900 });
		return {
			ok: true,
			backend: 'portable-core',
			mode: store.mode,
			focusRatio: eng.focusRatio,
			topRatio: eng.topRatio,
			splitReference: eng.reference.slots.length === 2,
			pinCollapsed: eng.pinCollapsed,
			checkpoint: store.checkpoint
				? { active: true, label: store.checkpoint.label, note: store.checkpoint.note }
				: { active: false },
			currentWorkspace: { index: 0, namedWorkspace: activeWs },
			namedWorkspaces: store.namedWorkspaces,
			windows: store.windows.map((w) => {
				const role = roleOf(w.id);
				return { ...w, role, ...laneStateOf(w.id, role) };
			}),
			pinQueue: [
				...(eng.pinned.slots[0] !== null
					? [
							{
								id: eng.pinned.slots[0],
								app: store.windows.find((w) => w.id === eng.pinned.slots[0])?.app ?? '',
								active: true,
								collapsed: eng.pinCollapsed,
							},
						]
					: []),
				...eng.pinned.waiting.map((id) => ({
					id,
					app: store.windows.find((w) => w.id === id)?.app ?? '',
					active: false,
					collapsed: false,
				})),
			],
			geometry,
		};
	};

	return {
		name: 'portable-core',
		call(req) {
			const store = loadStore();
			const eng = store.engine;
			const action = req.action;

			if (action === 'get_state') return formatState(store);

			if (action === 'designate_window') {
				const win = ensureWindow(store, req);
				applyQueueOp(eng, { op: 'snapshot' });
				applyQueueOp(eng, {
					op: 'designate',
					win: win.id,
					role: req.role,
					slot: req.slot,
				});
				saveStore(store);
				return formatState(store);
			}

			if (action === 'apply_layout') {
				applyQueueOp(eng, { op: 'snapshot' });
				store.mode = 'queue';
				if (typeof req.splitReference === 'boolean') {
					const isSplit = eng.reference.slots.length === 2;
					if (req.splitReference !== isSplit) applyQueueOp(eng, { op: 'toggle_split' });
				}
				if (typeof req.focusRatio === 'number' && Number.isFinite(req.focusRatio)) {
					eng.focusRatio = Math.max(0.2, Math.min(0.8, req.focusRatio));
				}

				const designations = Array.isArray(req.designations) ? req.designations : [];
				const laneSpecs = designations.filter(
					(d) => d?.role === 'focus' || d?.role === 'reference',
				);
				const pinSpecs = designations.filter((d) => d?.role === 'pinned');
				for (const spec of laneSpecs) {
					const win = ensureWindow(store, spec);
					applyQueueOp(eng, {
						op: 'designate',
						win: win.id,
						role: spec.role,
						slot: spec.slot,
					});
				}
				for (const spec of [...pinSpecs].reverse()) {
					const win = ensureWindow(store, spec);
					applyQueueOp(eng, { op: 'designate', win: win.id, role: 'pinned' });
				}

				if (req.workspaceName || req.folder) {
					let entry = resolveWorkspace(store.namedWorkspaces, req);
					const queue = {
						focus: [...eng.focus.slots, ...eng.focus.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
						reference: [...eng.reference.slots, ...eng.reference.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
						pinned: [...eng.pinned.slots, ...eng.pinned.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
						split: eng.reference.slots.length === 2,
						focusRatio: eng.focusRatio,
					};
					if (!entry) {
						entry = {
							id: `ws-${store.namedWorkspaces.length + 1}`,
							name: req.workspaceName || basename(req.folder),
							folder: req.folder ?? '',
							preset: req.preset ?? null,
							private: req.private !== false,
							queue: req.rememberForWorkspace ? queue : null,
						};
						store.namedWorkspaces.push(entry);
					} else {
						if (req.preset) entry.preset = req.preset;
						if (req.rememberForWorkspace) entry.queue = queue;
					}
					store.currentWorkspaceId = entry.id;
				}
				saveStore(store);
				return formatState(store);
			}

			if (action === 'save_layout') {
				if (req.mode === 'checkpoint') {
					const mainId = eng.focus.slots[0];
					const label = store.windows.find((w) => w.id === mainId)?.app ?? 'Queue';
					applyQueueOp(eng, { op: 'snapshot' });
					store.checkpoint = {
						label,
						note: String(req.note ?? '')
							.trim()
							.slice(0, 160),
						snapshot: eng.snapshots.at(-1),
					};
					saveStore(store);
					return formatState(store);
				}
				const wsName = req.workspaceName || (req.folder ? basename(req.folder) : '');
				if (!wsName && !store.currentWorkspaceId) {
					return {
						ok: false,
						error: 'Provide workspaceName or folder to save a workspace layout.',
					};
				}
				let entry =
					resolveWorkspace(store.namedWorkspaces, req) ??
					(!wsName ? store.namedWorkspaces.find((w) => w.id === store.currentWorkspaceId) : null);
				const queue = {
					focus:
						req.focusApps ??
						[...eng.focus.slots, ...eng.focus.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
					reference:
						req.referenceApps ??
						[...eng.reference.slots, ...eng.reference.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
					pinned:
						req.pinnedApps ??
						[...eng.pinned.slots, ...eng.pinned.waiting]
							.filter((id) => id !== null)
							.map((id) => store.windows.find((w) => w.id === id)?.app)
							.filter(Boolean),
					split: req.splitReference ?? eng.reference.slots.length === 2,
					focusRatio: req.focusRatio ?? eng.focusRatio,
				};
				if (!entry) {
					entry = {
						id: `ws-${store.namedWorkspaces.length + 1}`,
						name: wsName,
						folder: req.folder ?? '',
						preset: req.preset ?? null,
						private: req.private !== false,
						queue,
					};
					store.namedWorkspaces.push(entry);
				} else {
					entry.queue = queue;
					if (req.preset) entry.preset = req.preset;
				}
				store.currentWorkspaceId = entry.id;
				saveStore(store);
				return formatState(store);
			}

			if (action === 'manage_queue') {
				const allEligible = [
					...eng.focus.slots,
					...eng.focus.waiting,
					...eng.reference.slots,
					...eng.reference.waiting,
				].filter((id) => id !== null);
				const allPins = [...eng.pinned.slots, ...eng.pinned.waiting].filter((id) => id !== null);
				switch (req.op) {
					case 'swap': {
						const ref = eng.reference.slots.find((id) => id !== null);
						if (ref !== undefined) {
							applyQueueOp(eng, { op: 'snapshot' });
							applyQueueOp(eng, { op: 'swap', win: ref });
						}
						break;
					}
					case 'cycle_focus':
						applyQueueOp(eng, { op: 'snapshot' });
						applyQueueOp(eng, { op: 'cycle', lane: 'focus' });
						break;
					case 'cycle_reference':
						applyQueueOp(eng, { op: 'snapshot' });
						applyQueueOp(eng, { op: 'cycle', lane: 'reference' });
						break;
					case 'cycle_pinned':
						applyQueueOp(eng, { op: 'snapshot' });
						applyQueueOp(eng, { op: 'cycle', lane: 'pinned' });
						break;
					case 'toggle_split':
						applyQueueOp(eng, { op: 'snapshot' });
						applyQueueOp(eng, { op: 'toggle_split' });
						break;
					case 'toggle_ratio':
						applyQueueOp(eng, { op: 'snapshot' });
						applyQueueOp(eng, { op: 'toggle_ratio' });
						break;
					case 'collapse_pin':
						eng.pinCollapsed = eng.pinned.slots[0] !== null;
						break;
					case 'expand_pin':
						eng.pinCollapsed = false;
						break;
					case 'resume_place':
						if (store.checkpoint?.snapshot) {
							eng.snapshots.push(store.checkpoint.snapshot);
							applyQueueOp(eng, { op: 'undo', eligible: allEligible, pins: allPins });
							store.checkpoint = null;
						}
						break;
					case 'discard_place':
						store.checkpoint = null;
						break;
					case 'undo':
						applyQueueOp(eng, { op: 'undo', eligible: allEligible, pins: allPins });
						break;
					case 'stop_layout':
						store.mode = 'fifo';
						break;
					default:
						return { ok: false, error: `Unknown queue op: ${req.op}` };
				}
				saveStore(store);
				return formatState(store);
			}

			return { ok: false, error: `Unknown action: ${action}` };
		},
	};
}

function tryGnomeDbus(req) {
	if (process.env.HICKS_QUEUE_BACKEND === 'portable') return null;
	const res = spawnSync(
		'gdbus',
		[
			'call',
			'--session',
			'--dest',
			DBUS_DEST,
			'--object-path',
			DBUS_PATH,
			'--method',
			DBUS_METHOD,
			// Quote the JSON as a GVariant string so gdbus preserves its escapes.
			JSON.stringify(JSON.stringify(req)),
		],
		{ encoding: 'utf8', timeout: 2500 },
	);
	if (res.error?.code === 'ETIMEDOUT') return { ok: false, error: 'GNOME request timed out' };
	if (res.status !== 0) return null;
	return parseGdbusTuple(res.stdout) ?? { ok: false, error: 'Invalid GNOME response' };
}

export function createMcpBackend({ stateDir } = {}) {
	const portable = createPortableBackend(stateDir);
	return {
		call(req) {
			const workspaceWrite =
				(req.action === 'save_layout' && req.mode !== 'checkpoint') ||
				(req.action === 'apply_layout' &&
					(req.workspaceName || req.workspaceId || req.folder || req.rememberForWorkspace));
			if (workspaceWrite) {
				const state = tryGnomeDbus({ action: 'get_state', includeTitles: false });
				if (state && !state.folderScopedWorkspaces)
					return {
						ok: false,
						error: 'Reload the updated GNOME extension before writing a named workspace.',
					};
			}
			const live = tryGnomeDbus(req);
			if (live && typeof live === 'object') return live;
			return portable.call(req);
		},
	};
}

// ── MCP Tools, Prompts, and Resources ────────────────────────────────────────

const TOOLS = [
	{
		name: 'hicks_get_desktop_state',
		description:
			'Inspect the live Hick’s Queue desktop layout, Focus/Reference/Pinned lanes, Sidebar Pin Queue, active checkpoint, and saved named workspaces. Private workspaces redact window titles.',
		inputSchema: {
			type: 'object',
			properties: {
				includeTitles: {
					type: 'boolean',
					description:
						'Include raw window titles for non-private workspaces (omitted by default for privacy).',
				},
			},
		},
	},
	{
		name: 'hicks_suggest_layout',
		description:
			'Analyze a task description and optional project folder to recommend a Hick’s Law 3-lane desktop layout (Focus, Reference, and Pinned sidebar queue) with ready-to-apply parameters.',
		inputSchema: {
			type: 'object',
			required: ['task'],
			properties: {
				task: {
					type: 'string',
					description: 'Short description of what the user needs to work on.',
				},
				folder: {
					type: 'string',
					description: 'Optional absolute project or document folder path.',
				},
				preferSplit: {
					type: 'boolean',
					description: 'Override whether Reference should be split into Top and Bottom panes.',
				},
			},
		},
	},
	{
		name: 'hicks_apply_layout',
		description:
			'Set up or switch to a Hick’s Queue working layout (pass dryRun: true to preview it without changes): optionally open/create a named folder workspace, set split and column ratio, and designate windows into Focus, Reference, and the Pinned sidebar queue.',
		inputSchema: {
			type: 'object',
			properties: {
				workspaceName: { type: 'string' },
				folder: { type: 'string' },
				preset: {
					type: 'string',
					enum: ['Editor & Terminal', 'Matchstick Dev', 'Research & Notes'],
				},
				focusRatio: { type: 'number', minimum: 0.2, maximum: 0.8 },
				splitReference: { type: 'boolean' },
				launchPreset: { type: 'boolean' },
				rememberForWorkspace: { type: 'boolean' },
				private: { type: 'boolean' },
				dryRun: {
					type: 'boolean',
					description:
						'Return the planned moves and any saved-workspace write without changing the desktop. Use it to ask the operator before rearranging.',
				},
				designations: {
					type: 'array',
					items: {
						type: 'object',
						required: ['role'],
						properties: {
							windowId: { type: ['number', 'string'] },
							app: { type: 'string' },
							role: { type: 'string', enum: ['focus', 'reference', 'pinned'] },
							slot: { type: 'integer', minimum: 0, maximum: 1 },
						},
					},
				},
			},
		},
	},
	{
		name: 'hicks_designate_window',
		description:
			'Designate a specific desktop window (by opaque windowId or app identity) as Focus, Reference (optional Top=0 / Bottom=1 slot), or Pinned sidebar queue.',
		inputSchema: {
			type: 'object',
			required: ['role'],
			properties: {
				windowId: { type: ['number', 'string'] },
				app: { type: 'string' },
				role: { type: 'string', enum: ['focus', 'reference', 'pinned'] },
				slot: { type: 'integer', minimum: 0, maximum: 1 },
			},
		},
	},
	{
		name: 'hicks_save_layout',
		description:
			'Save a working layout either as a persistent Named Workspace arrangement (mode="workspace") or as a non-interactive Save Place interruption checkpoint with an optional note (mode="checkpoint").',
		inputSchema: {
			type: 'object',
			properties: {
				mode: { type: 'string', enum: ['workspace', 'checkpoint'], default: 'workspace' },
				workspaceName: { type: 'string' },
				folder: { type: 'string' },
				preset: { type: 'string' },
				note: {
					type: 'string',
					description: 'Optional short resume note when mode="checkpoint".',
				},
				focusApps: { type: 'array', items: { type: 'string' } },
				referenceApps: { type: 'array', items: { type: 'string' } },
				pinnedApps: { type: 'array', items: { type: 'string' } },
				splitReference: { type: 'boolean' },
				focusRatio: { type: 'number', minimum: 0.2, maximum: 0.8 },
				private: { type: 'boolean' },
			},
		},
	},
	{
		name: 'hicks_manage_queue',
		description:
			'Perform a queue transition: swap Focus & Reference, cycle any lane (including the Sidebar Pin Queue), toggle split or 67%/50% ratio, collapse/expand the sidebar, resume a saved place, or undo.',
		inputSchema: {
			type: 'object',
			required: ['op'],
			properties: {
				op: {
					type: 'string',
					enum: [
						'swap',
						'cycle_focus',
						'cycle_reference',
						'cycle_pinned',
						'toggle_split',
						'toggle_ratio',
						'collapse_pin',
						'expand_pin',
						'resume_place',
						'discard_place',
						'undo',
						'stop_layout',
					],
				},
			},
		},
	},
];

const PROMPTS = [
	{
		name: 'setup-task-layout',
		description:
			'Inspect the current desktop, suggest a Focus/Reference/Pinned Hick’s Queue layout for a task, and set up or checkpoint the workspace.',
		arguments: [
			{ name: 'task', description: 'What the operator needs to work on', required: true },
			{ name: 'folder', description: 'Optional project folder path', required: false },
		],
	},
];

const RESOURCES = [
	{
		uri: 'hicks://state/current',
		name: 'Current Hick’s Queue desktop state',
		mimeType: 'application/json',
	},
	{
		uri: 'hicks://guide/roles',
		name: 'Hick’s Queue Focus / Reference / Pinned procedure',
		mimeType: 'text/markdown',
	},
];

export function createMcpServer({ backend = createMcpBackend() } = {}) {
	const rolesGuidePath = fileURLToPath(
		new URL('../field-guide/guides/hicks-queue-roles.md', import.meta.url),
	);

	function handleRequest(msg) {
		if (!msg || typeof msg !== 'object') {
			return {
				jsonrpc: '2.0',
				id: null,
				error: { code: -32600, message: 'Invalid Request' },
			};
		}
		const { id, method, params = {} } = msg;
		// Notifications have no id and receive no response.
		if (id === undefined && method?.startsWith('notifications/')) {
			return null;
		}
		const ok = (result) => ({ jsonrpc: '2.0', id, result });
		const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

		switch (method) {
			case 'initialize':
				return ok({
					protocolVersion: params.protocolVersion || PROTOCOL_VERSION,
					capabilities: {
						tools: { listChanged: false },
						prompts: { listChanged: false },
						resources: { listChanged: false },
					},
					serverInfo: SERVER_INFO,
				});
			case 'ping':
				return ok({});
			case 'tools/list':
				return ok({ tools: TOOLS });
			case 'tools/call': {
				const name = params.name;
				const args = params.arguments ?? {};
				let payload;
				if (name === 'hicks_get_desktop_state') {
					payload = backend.call({
						action: 'get_state',
						includeTitles: Boolean(args.includeTitles),
					});
				} else if (name === 'hicks_suggest_layout') {
					if (typeof args.task !== 'string' || !args.task.trim()) {
						return fail(-32602, 'hicks_suggest_layout requires a non-empty task string.');
					}
					const state = backend.call({ action: 'get_state', includeTitles: false });
					if (state?.ok === false) return fail(-32603, state.error);
					payload = suggestLayoutForTask({
						task: args.task,
						folder: args.folder,
						openWindows: state.windows ?? [],
						namedWorkspaces: state.namedWorkspaces ?? [],
						preferSplit: args.preferSplit,
					});
				} else if (name === 'hicks_apply_layout') {
					if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean')
						return fail(-32602, 'dryRun must be boolean.');
					if (args.dryRun === true) {
						const state = backend.call({ action: 'get_state', includeTitles: false });
						payload = state?.ok === false ? state : planApplyLayout(args, state);
					} else {
						const { dryRun: _dryRun, ...rest } = args;
						payload = backend.call({ ...rest, action: 'apply_layout' });
					}
				} else if (name === 'hicks_designate_window') {
					if (!['focus', 'reference', 'pinned'].includes(args.role)) {
						return fail(-32602, 'role must be focus, reference, or pinned.');
					}
					payload = backend.call({ ...args, action: 'designate_window' });
				} else if (name === 'hicks_save_layout') {
					payload = backend.call({ mode: 'workspace', ...args, action: 'save_layout' });
				} else if (name === 'hicks_manage_queue') {
					payload = backend.call({ action: 'manage_queue', op: args.op });
				} else {
					return fail(-32601, `Unknown tool: ${name}`);
				}
				const isError = payload?.ok === false;
				return ok({
					content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
					structuredContent: payload,
					...(isError ? { isError: true } : {}),
				});
			}
			case 'prompts/list':
				return ok({ prompts: PROMPTS });
			case 'prompts/get': {
				if (params.name !== 'setup-task-layout') {
					return fail(-32602, `Unknown prompt: ${params.name}`);
				}
				const task = params.arguments?.task ?? 'current task';
				const folder = params.arguments?.folder ?? '';
				const lines = [
					`Help the user set up a Hick’s Queue desktop layout for: "${task}".`,
					folder ? `Project folder: ${folder}` : '',
					'1. Call `hicks_get_desktop_state` to see open apps, saved workspaces, and whether a checkpoint exists.',
					'2. If the user is switching away from active work, offer `hicks_save_layout` with `mode: "checkpoint"` first so they can resume later.',
					'3. Call `hicks_suggest_layout` with the task and folder to produce a Hick’s Law 3-lane plan (Focus, Reference, Pinned sidebar queue).',
					'4. Preview with hicks_apply_layout and dryRun: true, then ask for approval. Apply the approved plan with `hicks_apply_layout` and optionally persist it with `hicks_save_layout` (`mode: "workspace"`).',
				].filter(Boolean);
				return ok({
					description: 'Plan and configure a Hick’s Queue workspace for a task.',
					messages: [{ role: 'user', content: { type: 'text', text: lines.join('\n') } }],
				});
			}
			case 'resources/list':
				return ok({ resources: RESOURCES });
			case 'resources/read': {
				if (params.uri === 'hicks://state/current') {
					const state = backend.call({ action: 'get_state', includeTitles: false });
					return ok({
						contents: [
							{
								uri: params.uri,
								mimeType: 'application/json',
								text: JSON.stringify(state, null, 2),
							},
						],
					});
				}
				if (params.uri === 'hicks://guide/roles') {
					const text = existsSync(rolesGuidePath)
						? readFileSync(rolesGuidePath, 'utf8')
						: '# Focus, Reference, and Pinned\nUse Focus for main work, Reference for supporting context, and Pinned for persistent queued tools.';
					return ok({
						contents: [{ uri: params.uri, mimeType: 'text/markdown', text }],
					});
				}
				return fail(-32602, `Unknown resource URI: ${params.uri}`);
			}
			default:
				return fail(-32601, `Method not found: ${method}`);
		}
	}

	return { handleRequest };
}

// ── Dual-Framing Stdio Loop (Newline JSON-RPC 2.0 + Content-Length) ──────────

export function startStdioServer(server = createMcpServer()) {
	let buffer = Buffer.alloc(0);
	let useContentLength = false;

	const send = (response) => {
		if (!response) return;
		const json = JSON.stringify(response);
		if (useContentLength) {
			const bytes = Buffer.byteLength(json, 'utf8');
			process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
		} else {
			process.stdout.write(`${json}\n`);
		}
	};

	const processMessage = (rawJson) => {
		try {
			const msg = JSON.parse(rawJson);
			send(server.handleRequest(msg));
		} catch {
			send({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error' },
			});
		}
	};

	const drain = () => {
		while (buffer.length > 0) {
			// Skip leading blank CR/LF between frames
			while (buffer.length > 0 && (buffer[0] === 0x0a || buffer[0] === 0x0d)) {
				buffer = buffer.subarray(1);
			}
			if (buffer.length === 0) return;

			if (buffer.subarray(0, 15).toString('ascii').toLowerCase().startsWith('content-length:')) {
				useContentLength = true;
				const headerEnd = buffer.indexOf('\r\n\r\n');
				if (headerEnd === -1) return;
				const header = buffer.subarray(0, headerEnd).toString('ascii');
				const match = header.match(/content-length:\s*(\d+)/i);
				if (!match) {
					buffer = buffer.subarray(headerEnd + 4);
					continue;
				}
				const len = Number(match[1]);
				const bodyStart = headerEnd + 4;
				if (buffer.length < bodyStart + len) return;
				const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
				buffer = buffer.subarray(bodyStart + len);
				processMessage(body);
			} else {
				const nl = buffer.indexOf(0x0a);
				if (nl === -1) return;
				const line = buffer.subarray(0, nl).toString('utf8').trim();
				buffer = buffer.subarray(nl + 1);
				if (line) processMessage(line);
			}
		}
	};

	process.stdin.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
		drain();
	});
	process.stdin.on('end', () => {
		const leftover = buffer.toString('utf8').trim();
		if (leftover?.startsWith('{')) processMessage(leftover);
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	startStdioServer();
}
