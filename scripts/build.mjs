import { build } from 'esbuild';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const plugin = new URL('plugins/ibos-daily-departures/', root);
const bundle = new URL('dist/ibos.mjs', plugin);

const result = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/index.mjs'],
  outfile: 'plugins/ibos-daily-departures/dist/ibos.mjs',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: false,
  minify: true,
  legalComments: 'inline',
  write: false,
  metafile: true,
});

for (const { imports } of Object.values(result.metafile.outputs)) {
  for (const { path } of imports) {
    if (!isBuiltin(path)) throw new Error('Unexpected bundle import: ' + path);
  }
}

const bundledPackages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const entry = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  if (entry) bundledPackages.add(entry[1]);
}

const notices = ['Third-party notices for iBOS Daily Departures'];
for (const name of [...bundledPackages].sort()) {
  const directory = new URL('node_modules/' + name + '/', root);
  const { version } = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
  const files = (await readdir(directory)).filter((file) => /^(?:license|notice)(?:\..+)?$/i.test(file)).sort();
  if (!files.some((file) => /^license/i.test(file))) throw new Error('Missing license for ' + name);
  for (const file of files) {
    const contents = await readFile(new URL(file, directory), 'utf8');
    notices.push(name + '@' + version + ' — ' + file, contents.replace(/\r\n/g, '\n').trimEnd());
  }
}

await mkdir(new URL('dist/', plugin), { recursive: true });
await writeFile(bundle, result.outputFiles[0].contents);
await writeFile(new URL('THIRD_PARTY_NOTICES.txt', plugin), notices.join('\n\n') + '\n');
