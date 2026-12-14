import './workspace/index.js';

const $ = (selector) => document.querySelector(selector);
const examples = {
	sky: {
		title: 'A night on the ridge',
		note: '21:15   The sky finally cleared.\n\nI found a crooked W above the trees. The star in the middle looked brighter than the others.\n\nNext time, bring a red flashlight.',
		source: 'Cassiopeia',
		excerpt: 'Five bright stars trace a W. Turn the sketch upside down and the W becomes an M.',
		secondTitle: 'Last week’s log',
		second: 'The trees blocked the view from the trailhead. Try the open ridge next time.',
		tasks: ['Find the W', 'Sketch the stars', 'Compare both nights'],
	},
	interview: {
		title: 'How writers get back on track',
		note: 'Sam keeps the current draft beside a transcript.\n\nWhen a call interrupts the writing, the first thing Sam looks for is the last unfinished sentence.',
		source: 'Interview transcript',
		excerpt:
			'“Before I pick up the phone, I leave myself one line about what I was going to write next.”',
		secondTitle: 'Earlier interview',
		second: '“I highlight the sentence I want to come back to, then close everything else.”',
		tasks: ['Read the transcript', 'Save a quote', 'Compare routines'],
	},
	bug: {
		title: 'Lost draft after switching tabs',
		note: 'Steps to reproduce\n\n1. Start a draft.\n2. Open the preview.\n3. Return to the editor.\n\nExpected result\nThe draft is still there.',
		source: 'Tester’s report',
		excerpt:
			'“The title stayed, but the last paragraph disappeared when I came back from preview.”',
		secondTitle: 'Earlier test',
		second:
			'The same draft survived a window resize. Check whether switching tabs recreates the editor.',
		tasks: ['Read the report', 'Reproduce the issue', 'Check the fix'],
	},
};
const select = $('#example');
const notes = $('#notes');
const desk = $('disclosure-workspace');
const drafts = new Map();
function countWords() {
	const count = notes.value.match(/\S+/gu)?.length ?? 0;
	$('#word-count').value = count === 1 ? '1 word' : `${count} words`;
}
function progress() {
	const total = $('#task-list').childElementCount;
	const done = document.querySelectorAll('#task-list :checked').length;
	$('#progress').value = `${done} of ${total} complete`;
}
function task(text, checked = false) {
	const label = document.createElement('label');
	const box = document.createElement('input');
	box.type = 'checkbox';
	box.checked = checked;
	label.append(box, text);
	$('#task-list').append(label);
}
function currentTasks() {
	return [...document.querySelectorAll('#task-list label')].map((label) => [
		label.textContent,
		label.querySelector('input').checked,
	]);
}

let current;
function changeExample() {
	if (current) {
		drafts.set(current, {
			note: notes.value,
			tasks: currentTasks(),
			pending: $('#new-task').value,
			layout: desk.state,
			scroll: notes.scrollTop,
			start: notes.selectionStart,
			end: notes.selectionEnd,
		});
	}
	current = select.value;
	const item = examples[current];
	const saved = drafts.get(current);
	for (const [attr, key] of [
		['split', 'split'],
		['swapped', 'swapped'],
		['pin-collapsed', 'pinCollapsed'],
	]) {
		desk.toggleAttribute(attr, saved?.layout[key] ?? false);
	}
	$('#note-title').textContent = item.title;
	notes.value = saved?.note ?? item.note;
	notes.setSelectionRange(saved?.start ?? 0, saved?.end ?? 0);
	notes.scrollTop = saved?.scroll ?? 0;
	$('#stars').style.display = current === 'sky' ? 'block' : 'none';
	$('#source-title').textContent = item.source;
	$('#excerpt').textContent = item.excerpt;
	$('#second-title').textContent = item.secondTitle;
	$('#second').textContent = item.second;
	$('#task-list').replaceChildren();
	const tasks = saved?.tasks ?? item.tasks.map((text, i) => [text, i === 0]);
	for (const [text, checked] of tasks) task(text, checked);
	$('#new-task').value = saved?.pending ?? '';
	countWords();
	progress();
}
select.onchange = changeExample;
notes.oninput = countWords;
$('#task-list').onchange = progress;
$('#insert').onclick = () => {
	const { source, excerpt } = examples[current];
	const quote = `${notes.value ? '\n\n' : ''}> ${excerpt}\n> — ${source}`;
	notes.setRangeText(quote, notes.value.length, notes.value.length, 'end');
	notes.focus();
	notes.scrollTop = notes.scrollHeight;
	countWords();
};
$('#add-task').onsubmit = (event) => {
	event.preventDefault();
	const field = $('#new-task');
	if (field.value.trim()) task(field.value.trim());
	field.value = '';
	field.focus();
	progress();
};
$('#download').onclick = () => {
	const list = currentTasks()
		.map(([text, done]) => `- [${done ? 'x' : ' '}] ${text}`)
		.join('\n');
	const md = `# ${examples[current].title}\n\n${notes.value}\n\n## Next steps\n\n${list}\n`;
	const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown;charset=utf-8' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = `${current}-notes.md`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
};
changeExample();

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
				results.textContent = 'No matching guides. Try “notes” or “keyboard”.';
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
	if (current.hash === '#guides' && !started) {
		started = true;
		guides();
	}
	if (links.some((link) => link.hash === location.hash)) $('#tools').scrollIntoView();
}
window.addEventListener('hashchange', showTool);
showTool();
