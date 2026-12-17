import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	createMcpServer,
	createPortableBackend,
	parseGdbusTuple,
	planApplyLayout,
	suggestLayoutForTask,
} from '../mcp.mjs';

const mcpScript = fileURLToPath(new URL('../mcp.mjs', import.meta.url));

test('parseGdbusTuple extracts JSON payloads from gdbus output', () => {
	assert.deepEqual(parseGdbusTuple('(\'{"ok":true,"mode":"queue"}\',)\n'), {
		ok: true,
		mode: 'queue',
	});
	assert.equal(parseGdbusTuple('invalid'), null);
});

test('suggestLayoutForTask tailors Focus, Reference, and Pin Queue by task and project folder', (t) => {
	const projectDir = mkdtempSync(join(tmpdir(), 'hicks-project-'));
	t.after(() => rmSync(projectDir, { recursive: true, force: true }));
	writeFileSync(join(projectDir, 'package.json'), '{"name":"demo"}');
	mkdirSync(join(projectDir, 'docs'));

	const debugPlan = suggestLayoutForTask({
		task: 'Fix failing login test and inspect server logs',
		folder: projectDir,
	});
	assert.equal(debugPlan.archetype, 'debugging');
	assert.equal(debugPlan.recommendation.focus.app, 'code');
	assert.equal(debugPlan.recommendation.reference.split, true);
	assert.deepEqual(debugPlan.recommendation.reference.apps, ['terminal', 'chrome']);
	assert.equal(debugPlan.recommendation.pinned.apps.length, 2);

	const triagePlan = suggestLayoutForTask({
		task: 'Process monthly invoices and receipts against calendar schedule',
	});
	assert.equal(triagePlan.archetype, 'operations-triage');
	assert.ok(triagePlan.recommendation.pinned.apps.includes('nautilus'));
	assert.ok(triagePlan.recommendation.pinned.apps.includes('calendar'));

	const savedPlan = suggestLayoutForTask({
		task: 'Continue work in demo',
		folder: projectDir,
		namedWorkspaces: [
			{
				id: 'ws-demo',
				name: 'Demo Repo',
				folder: projectDir,
				preset: 'Editor & Terminal',
				queue: { focus: ['code'], reference: ['terminal'], split: false },
			},
		],
	});
	assert.equal(savedPlan.matchedWorkspace?.name, 'Demo Repo');
	assert.equal(savedPlan.recommendation.reference.split, false);
});

test('MCP stdio server handles newline JSON-RPC lifecycle, task suggestion, apply, save, and queue transitions', (t) => {
	const stateDir = mkdtempSync(join(tmpdir(), 'hicks-mcp-state-'));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));

	const requests = [
		{
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '2024-11-05', clientInfo: { name: 'codex-test', version: '1.0' } },
		},
		{ jsonrpc: '2.0', method: 'notifications/initialized' },
		{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
		{
			jsonrpc: '2.0',
			id: 3,
			method: 'prompts/get',
			params: { name: 'setup-task-layout', arguments: { task: 'Debug webhook retries' } },
		},
		{
			jsonrpc: '2.0',
			id: 4,
			method: 'resources/read',
			params: { uri: 'hicks://guide/roles' },
		},
		{
			jsonrpc: '2.0',
			id: 5,
			method: 'tools/call',
			params: {
				name: 'hicks_suggest_layout',
				arguments: { task: 'Debug failing webhook retry test', folder: '/workspace/example-app' },
			},
		},
		{
			jsonrpc: '2.0',
			id: 6,
			method: 'tools/call',
			params: {
				name: 'hicks_apply_layout',
				arguments: {
					workspaceName: 'Example App',
					folder: '/workspace/example-app',
					splitReference: true,
					focusRatio: 0.5,
					rememberForWorkspace: true,
					designations: [
						{ app: 'code', role: 'focus' },
						{ app: 'terminal', role: 'reference', slot: 0 },
						{ app: 'chrome', role: 'reference', slot: 1 },
						{ app: 'todoist', role: 'pinned' },
						{ app: 'obsidian', role: 'pinned' },
					],
				},
			},
		},
		{
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/call',
			params: {
				name: 'hicks_save_layout',
				arguments: { mode: 'checkpoint', note: 'Resume webhook test after standup' },
			},
		},
		{
			jsonrpc: '2.0',
			id: 8,
			method: 'tools/call',
			params: { name: 'hicks_manage_queue', arguments: { op: 'cycle_pinned' } },
		},
		{
			jsonrpc: '2.0',
			id: 9,
			method: 'tools/call',
			params: { name: 'hicks_get_desktop_state', arguments: {} },
		},
	];

	const res = spawnSync('node', [mcpScript], {
		input: `${requests.map((r) => JSON.stringify(r)).join('\n')}\n`,
		env: {
			...process.env,
			HICKS_QUEUE_BACKEND: 'portable',
			HICKS_QUEUE_STATE_DIR: stateDir,
		},
		encoding: 'utf8',
	});
	assert.equal(res.status, 0, res.stderr);

	const replies = res.stdout
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line));
	const byId = new Map(replies.map((r) => [r.id, r]));

	assert.equal(byId.get(1).result.serverInfo.name, 'hicks-queue-mcp');
	assert.equal(byId.get(2).result.tools.length, 6);
	assert.match(byId.get(3).result.messages[0].content.text, /hicks_suggest_layout/);
	assert.match(byId.get(4).result.contents[0].text, /Focus/);

	const suggestion = byId.get(5).result.structuredContent;
	assert.equal(suggestion.archetype, 'debugging');

	const applied = byId.get(6).result.structuredContent;
	assert.equal(applied.splitReference, true);
	assert.equal(applied.focusRatio, 0.5);
	assert.equal(applied.pinQueue[0].app, 'todoist');
	assert.equal(applied.pinQueue[1].app, 'obsidian');

	const checkpointed = byId.get(7).result.structuredContent;
	assert.equal(checkpointed.checkpoint.active, true);
	assert.equal(checkpointed.checkpoint.note, 'Resume webhook test after standup');

	const cycled = byId.get(8).result.structuredContent;
	assert.equal(cycled.pinQueue[0].app, 'obsidian');

	const finalState = byId.get(9).result.structuredContent;
	assert.equal(finalState.namedWorkspaces.length, 1);
	assert.equal(finalState.namedWorkspaces[0].name, 'Example App');
});

test('MCP stdio server also accepts Content-Length framing', (t) => {
	const stateDir = mkdtempSync(join(tmpdir(), 'hicks-mcp-cl-'));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));

	const frame = (obj) => {
		const body = JSON.stringify(obj);
		return `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
	};
	const res = spawnSync('node', [mcpScript], {
		input: frame({ jsonrpc: '2.0', id: 42, method: 'ping' }),
		env: {
			...process.env,
			HICKS_QUEUE_BACKEND: 'portable',
			HICKS_QUEUE_STATE_DIR: stateDir,
		},
		encoding: 'utf8',
	});
	assert.equal(res.status, 0, res.stderr);
	assert.match(res.stdout, /^Content-Length: \d+\r\n\r\n/);
	const body = res.stdout.split('\r\n\r\n')[1];
	assert.deepEqual(JSON.parse(body), { jsonrpc: '2.0', id: 42, result: {} });
});

test('GVariant decoding preserves JSON escapes in multiline notes and paths', () => {
	const payload = { note: "one\ntwo's\tthree", path: 'C:\\new\\test' };
	const encoded = JSON.stringify(payload).replace(/[\\']/g, (c) => `\\${c}`);
	assert.deepEqual(parseGdbusTuple(`('${encoded}',)`), payload);
});

test('suggestLayoutForTask follows the task subject, uses open windows once, and never targets another saved workspace', () => {
	const win = (id, app, role = null) => ({ id, app, role });
	const openWindows = [
		win(1, 'google-chrome google-chrome'),
		win(2, 'md.obsidian.obsidian md.obsidian.obsidian'),
		win(3, 'gnome-terminal gnome-terminal-server org.gnome.terminal'),
		win(4, 'com.anthropic.claude com.anthropic.claude'),
	];
	const namedWorkspaces = [
		{ id: 'ws-1', name: 'matchstick', folder: '/work/matchstick', queue: null },
	];
	const plan = suggestLayoutForTask({
		task: 'Review the policy draft in a Google Doc, vault notes in Obsidian, fleet terminal for reference, chat pinned, for matchstick',
		folder: '/work/elsewhere',
		openWindows,
		namedWorkspaces,
	});
	assert.equal(plan.recommendation.focus.app, 'chrome');
	assert.deepEqual(plan.recommendation.reference.apps, ['obsidian', 'terminal']);
	assert.deepEqual(plan.recommendation.pinned.apps, ['claude']);
	const apps = plan.applyArgs.designations.map((d) => d.app);
	assert.equal(new Set(apps).size, apps.length);
	assert.notEqual(plan.applyArgs.workspaceName.toLowerCase(), 'matchstick');
	assert.equal(plan.matchedWorkspace, null);

	// dryRun reports the write a bad target would cause, and changes nothing.
	const preview = planApplyLayout(
		{
			workspaceName: 'matchstick',
			rememberForWorkspace: true,
			designations: [{ app: 'chrome', role: 'focus' }],
		},
		{ windows: openWindows, namedWorkspaces },
	);
	assert.equal(preview.changesApplied, false);
	assert.match(preview.plan.workspace.effect, /overwrite/);
});

test('single mentions, same-clause order, empty desktops and missing saved apps', () => {
	const chrome = { id: 1, app: 'google-chrome' };
	const obsidian = { id: 2, app: 'obsidian' };
	const plan = (task, openWindows, extra = {}) =>
		suggestLayoutForTask({ task, openWindows, ...extra }).applyArgs.designations;
	assert.deepEqual(plan('Review a Google Doc', [chrome]), [
		{ role: 'focus', app: 'chrome', windowId: 1 },
	]);
	assert.deepEqual(
		plan('Use Obsidian with Chrome', [chrome, obsidian]).map((d) => d.windowId),
		[2, 1],
	);
	assert.deepEqual(plan('Review the policy', []), []);
	assert.deepEqual(
		plan('Continue', [chrome], {
			folder: '/example',
			namedWorkspaces: [{ folder: '/example', name: 'Example', queue: { focus: ['code'] } }],
		}).map((d) => d.windowId),
		[1],
	);
	assert.deepEqual(
		plan('Check terminal', [{ id: 3, app: 'org.gnome.Ptyxis' }]).map((d) => d.windowId),
		[3],
	);
});

test('preview through MCP is read-only, warns about active writes and rejects mistyped dryRun', () => {
	const calls = [];
	const state = {
		ok: true,
		backend: 'gnome-dbus',
		folderScopedWorkspaces: true,
		windows: [],
		currentWorkspace: { namedWorkspace: { name: 'Active' } },
	};
	const server = createMcpServer({
		backend: {
			call(req) {
				calls.push(req.action);
				return state;
			},
		},
	});
	const send = (args) =>
		server.handleRequest({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'hicks_apply_layout', arguments: args },
		});
	const result = send({ dryRun: true, rememberForWorkspace: true }).result.structuredContent;
	assert.match(result.plan.workspace.effect, /overwrite/);
	assert.equal(result.plan.workspace.name, 'Active');
	assert.equal(
		send({ dryRun: true, workspaceName: 'Missing' }).result.structuredContent.plan.workspace.effect,
		'none',
	);
	assert.equal(send({ dryRun: 'true' }).error.code, -32602);
	assert.deepEqual(calls, ['get_state', 'get_state']);
});

test('portable save respects explicit folders and does not invent a preset', (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'queue-preview-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const backend = createPortableBackend(dir);
	const first = backend.call({
		action: 'save_layout',
		folder: '/one',
		workspaceName: 'Example',
		preset: 'Research & Notes',
	});
	const second = backend.call({ action: 'save_layout', folder: '/two', workspaceName: 'Example' });
	assert.equal(second.namedWorkspaces.length, 2);
	assert.deepEqual(second.namedWorkspaces[0], first.namedWorkspaces[0]);
	assert.equal(second.currentWorkspace.namedWorkspace.preset, null);
});
