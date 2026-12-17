import { fileURLToPath } from 'node:url';
import { build, readGuides, show } from './guide.js';

const dir = fileURLToPath(new URL('guides/', import.meta.url));
const output = fileURLToPath(new URL('dist/', import.meta.url));
const [command, ...args] = process.argv.slice(2);
const usage = 'Usage: node cli.js check | build | list [term] | show <id>';

try {
	if (command === 'check' && !args.length) {
		console.log(`Checked ${readGuides(dir).length} guides.`);
	} else if (command === 'build' && !args.length) {
		console.log(`Built ${build(dir, output)} guides in field-guide/dist/.`);
	} else if (command === 'list') {
		const term = args.join(' ').toLowerCase();
		const entries = readGuides(dir)
			.map((guide) => guide.entry)
			.filter(({ id, title, summary, tags }) =>
				[id, title, summary, ...tags].some((field) => field.toLowerCase().includes(term)),
			);
		console.log(JSON.stringify(entries, null, 2));
	} else if (command === 'show' && args.length === 1) {
		process.stdout.write(show(dir, args[0]));
	} else if ((command === '--help' || command === '-h') && !args.length) {
		console.log(usage);
	} else {
		throw new Error(usage);
	}
} catch (error) {
	console.error(`field-guide: ${error.message}`);
	process.exitCode = 1;
}
