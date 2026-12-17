import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyQueueOp, createQueueState } from '../../hicks-queue-wm/history.js';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const fixtures = JSON.parse(
	readFileSync(new URL('../fixtures/conformance.json', import.meta.url), 'utf8'),
);

function hasCargo() {
	const res = spawnSync('cargo', ['--version'], { encoding: 'utf8' });
	return res.status === 0;
}

function hasWasmTarget() {
	const res = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' });
	return res.status === 0 && res.stdout.includes('wasm32-unknown-unknown');
}

function assertMatches(actual, expected, label) {
	assert.deepEqual(actual.focus, expected.focus, `${label}: focus mismatch`);
	assert.deepEqual(actual.reference, expected.reference, `${label}: reference mismatch`);
	assert.deepEqual(actual.pinned, expected.pinned, `${label}: pinned mismatch`);
	assert.equal(actual.pinCollapsed, expected.pinCollapsed, `${label}: pinCollapsed mismatch`);
}

test('JS core engine (history.js) passes all platform-neutral conformance scenarios', () => {
	for (const scenario of fixtures.scenarios) {
		const state = createQueueState();
		for (const step of scenario.steps) {
			applyQueueOp(state, step);
		}
		assertMatches(state, scenario.expectBeforeUndo, `JS ${scenario.name} (before undo)`);
		if (scenario.undo) {
			applyQueueOp(state, { op: 'undo', ...scenario.undo });
			assertMatches(state, scenario.expectAfterUndo, `JS ${scenario.name} (after undo)`);
		}
	}
});

test('Rust native crate tests, JSON-stdio binary, and wasm32 module match JS conformance', async (t) => {
	if (!hasCargo()) {
		t.skip('cargo toolchain not installed');
		return;
	}

	const targetDir = mkdtempSync(join(tmpdir(), 'hicks-queue-core-'));
	t.after(() => rmSync(targetDir, { recursive: true, force: true }));

	const env = { ...process.env, CARGO_TARGET_DIR: targetDir };

	// 1. Native Rust unit tests
	const unit = spawnSync('cargo', ['test', '--offline'], {
		cwd: pkgDir,
		env,
		encoding: 'utf8',
	});
	assert.equal(unit.status, 0, `cargo test failed:\n${unit.stdout}\n${unit.stderr}`);

	// 2. Native stdio JSON-lines binary conformance
	const buildBin = spawnSync('cargo', ['build', '--offline', '--bin', 'hicks-queue-core'], {
		cwd: pkgDir,
		env,
		encoding: 'utf8',
	});
	assert.equal(buildBin.status, 0, `cargo build bin failed:\n${buildBin.stderr}`);
	const binPath = join(targetDir, 'debug', 'hicks-queue-core');

	for (const scenario of fixtures.scenarios) {
		const lines = scenario.steps.map((s) => JSON.stringify(s));
		if (scenario.undo) {
			lines.push(JSON.stringify({ op: 'undo', ...scenario.undo }));
		}
		const run = spawnSync(binPath, [], {
			input: `${lines.join('\n')}\n`,
			encoding: 'utf8',
		});
		assert.equal(run.status, 0, `binary failed: ${run.stderr}`);
		const outputs = run.stdout
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line));
		const beforeIdx = scenario.steps.length - 1;
		assertMatches(
			outputs[beforeIdx],
			scenario.expectBeforeUndo,
			`Rust stdio ${scenario.name} (before undo)`,
		);
		if (scenario.undo) {
			assertMatches(
				outputs.at(-1),
				scenario.expectAfterUndo,
				`Rust stdio ${scenario.name} (after undo)`,
			);
		}
	}

	// Use raw text so JS number rounding cannot mask a lost 64-bit ID.
	const id = '18446744073709551615';
	const large = spawnSync(binPath, [], {
		input: `{"op":"start","visible":[1,${id}],"active":${id}}\n{"op":"designate","win":${id},"role":"pinned"}\n`,
		encoding: 'utf8',
	});
	assert.equal(large.status, 0, large.stderr);
	const [started, pinned] = large.stdout.split('\n');
	assert.ok(started.includes(`"focus":{"slots":[${id}]`));
	assert.ok(pinned.includes(`"pinned":{"slots":[${id}]`));

	// 3. WebAssembly (wasm32-unknown-unknown) execution in Node WebAssembly
	if (!hasWasmTarget()) {
		return;
	}
	const buildWasm = spawnSync(
		'cargo',
		['build', '--offline', '--lib', '--release', '--target', 'wasm32-unknown-unknown'],
		{ cwd: pkgDir, env, encoding: 'utf8' },
	);
	assert.equal(buildWasm.status, 0, `wasm build failed:\n${buildWasm.stderr}`);

	const wasmPath = join(
		targetDir,
		'wasm32-unknown-unknown',
		'release',
		'hicks_queue_core.wasm',
	);
	const wasmBytes = readFileSync(wasmPath);
	const { instance } = await WebAssembly.instantiate(wasmBytes);
	const api = instance.exports;

	const readWasmState = (ptr) => {
		const readLane = (code, slotCount) => {
			const slots = [];
			for (let i = 0; i < slotCount; i++) {
				const val = Number(api.hq_active_in_lane(ptr, code, i));
				slots.push(val === 0 ? null : val);
			}
			const wLen = api.hq_waiting_len(ptr, code);
			const waiting = [];
			for (let i = 0; i < wLen; i++) {
				waiting.push(Number(api.hq_waiting_at(ptr, code, i)));
			}
			return { slots, waiting };
		};
		return {
			focus: readLane(0, 1),
			reference: readLane(1, api.hq_active_in_lane(ptr, 1, 1) ? 2 : 1),
			pinned: readLane(2, 1),
			pinCollapsed: api.hq_pin_collapsed(ptr) !== 0,
		};
	};

	const roleCode = (role) => (role === 'focus' ? 0 : role === 'reference' ? 1 : 2);
	const laneCode = (lane) => (lane === 'focus' ? 0 : lane === 'reference' ? 1 : 2);

	for (const scenario of fixtures.scenarios) {
		const ptr = api.hq_new();
		let refSlots = 1;
		try {
			for (const step of scenario.steps) {
				if (step.op === 'start') {
					// Seed Focus with active first, then remaining visible windows
					const ordered = [
						...(step.active ? [step.active] : []),
						...step.visible.filter((w) => w !== step.active),
					];
					for (let i = ordered.length - 1; i >= 0; i--) {
						api.hq_designate(ptr, BigInt(ordered[i]), 0, -1);
					}
				} else if (step.op === 'designate') {
					api.hq_designate(
						ptr,
						BigInt(step.win),
						roleCode(step.role),
						step.slot ?? -1,
					);
				} else if (step.op === 'minimize') {
					api.hq_minimize(ptr, BigInt(step.win));
				} else if (step.op === 'cycle') {
					api.hq_cycle(ptr, laneCode(step.lane));
				} else if (step.op === 'swap') {
					api.hq_swap(ptr, BigInt(step.win));
				} else if (step.op === 'toggle_split') {
					api.hq_toggle_split(ptr);
					refSlots = refSlots === 1 ? 2 : 1;
				} else if (step.op === 'snapshot') {
					api.hq_snapshot_push(ptr);
				}
			}
			const actual = readWasmState(ptr);
			if (refSlots === 2 && actual.reference.slots.length === 1) {
				actual.reference.slots.push(null);
			}
			assertMatches(actual, scenario.expectBeforeUndo, `WASM ${scenario.name} (before undo)`);
			if (scenario.undo) {
				api.hq_snapshot_undo(ptr);
				const afterUndo = readWasmState(ptr);
				assertMatches(afterUndo, scenario.expectAfterUndo, `WASM ${scenario.name} (after undo)`);
			}
		} finally {
			api.hq_free(ptr);
		}
	}
});
