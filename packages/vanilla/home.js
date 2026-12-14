import './workspace/index.js';

const $ = (selector) => document.querySelector(selector);
const position = $('#position');
const play = $('#play');
let timer;
const prices = [
	102, 103, 102, 105, 106, 104, 103, 106, 107, 109, 108, 111, 112, 110, 109, 106, 104, 105, 107,
	106, 109, 112, 113, 115, 114, 116, 117, 115, 113, 114, 111, 113, 116, 119, 118, 116, 117, 119,
	120, 122, 121, 119, 118, 120, 123, 124, 122, 121, 125,
];
function draw() {
	const minute = position.valueAsNumber;
	const time = new Date(Date.UTC(2026, 0, 1, 9, 30 + minute)).toISOString().slice(11, 16);
	$('#clock').value = time;
	position.setAttribute('aria-valuetext', time);
	$('#price').value = prices[minute].toFixed(2);
	const plot = $('#plot');
	plot.setAttribute('aria-label', `Simulated price at ${time} is ${prices[minute]}`);
	// All geometry comes from the fixed local sample.
	const y = (v) => 178 - (v - 100) * 6.4;
	const lines = [105, 110, 115, 120, 125].map(
		(v) =>
			`<path stroke="#314037" stroke-dasharray="3 4" d="M0 ${y(v)}H465"/><text x="478" y="${y(v) + 4}" fill="#abb8af" font-size="12">${v}</text>`,
	);
	const bars = prices.slice(0, minute + 1).map((close, i) => {
		const open = prices[i - 1] ?? 101;
		const x = 6 + i * 9.4;
		const top = y(Math.max(open, close));
		const bottom = y(Math.min(open, close));
		const color = open <= close ? '#acff85' : '#ff9680';
		return `<path stroke="${color}" d="M${x} ${top - 5 - (i % 3)}V${bottom + 4 + (i % 5)}"/><rect x="${x - 3}" y="${top}" width="6" height="${bottom - top}" fill="${color}"/>`;
	});
	plot.innerHTML = lines.join('') + bars.join('');
}

function pause() {
	clearInterval(timer);
	timer = undefined;
	play.textContent = '▶';
	play.setAttribute('aria-label', 'Play sample replay');
}
function seek(minute) {
	pause();
	position.value = minute;
	draw();
}
play.onclick = () => {
	if (timer) return pause();
	if (position.value === position.max) seek(0);
	play.textContent = 'Ⅱ';
	play.setAttribute('aria-label', 'Pause sample replay');
	timer = setInterval(() => {
		position.stepUp();
		draw();
		if (position.value === position.max) pause();
	}, 600);
};
position.oninput = draw;
$('#restart').onclick = () => seek(0);
for (const button of document.querySelectorAll('[data-minute]'))
	button.onclick = () => seek(button.dataset.minute);
document.addEventListener('visibilitychange', () => {
	if (document.hidden) pause();
});
draw();

function updateTasks() {
	const tasks = document.querySelectorAll('.tasks input');
	const done = [...tasks].filter((input) => input.checked).length;
	$('#progress').value = `${done} of ${tasks.length} complete`;
}
$('.tasks').onchange = updateTasks;
updateTasks();

async function load(path, type) {
	const result = await fetch(`field-guide/${path}`);
	if (!result.ok) throw Error('Guide unavailable');
	return result[type]();
}

async function guides() {
	const query = $('#query');
	const results = $('#results');
	try {
		const entries = await load('index.json', 'json');
		query.oninput = () => {
			results.replaceChildren();
			const term = query.value.toLowerCase().trim();
			for (const item of entries) {
				if (
					![item.title, item.summary, item.id, ...item.tags].join(' ').toLowerCase().includes(term)
				)
					continue;
				const details = document.createElement('details');
				const summary = document.createElement('summary');
				const description = document.createElement('p');
				const body = document.createElement('pre');
				summary.textContent = item.title;
				description.textContent = item.summary;
				details.append(summary, body);
				results.append(description, details);
				details.ontoggle = async () => {
					if (!details.open || body.textContent) return;
					body.textContent = 'Loading…';
					try {
						body.textContent = await load(item.path, 'text');
					} catch {
						body.textContent = 'Could not load this procedure. Search again to retry.';
					}
				};
			}
			if (!results.childElementCount)
				results.textContent = 'No matching guides. Try “replay” or “keyboard”.';
		};
		query.oninput();
	} catch {
		results.textContent = 'The guide index could not load. Open the index link below to check it.';
	}
}

let started = false;
const links = [...document.querySelectorAll('.picker a')];
function showTool() {
	const current = links.find((link) => link.hash === location.hash) ?? links[0];
	for (const link of links) {
		$(link.hash).hidden = link !== current;
		if (link === current) link.setAttribute('aria-current', 'location');
		else link.removeAttribute('aria-current');
	}
	if (current.hash !== '#workspace') pause();
	if (current.hash === '#guides' && !started) {
		started = true;
		guides();
	}
	if (links.some((link) => link.hash === location.hash)) $('#tools').scrollIntoView();
}
window.addEventListener('hashchange', showTool);
showTool();
