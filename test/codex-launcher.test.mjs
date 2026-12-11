import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('Codex launcher resolves the adjacent marketplace without a terminal', async () => {
  const html = await readFile(new URL('../packaging/Open in Codex.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const cases = [
    ['file:///Users/Local%20User/Downloads/Open%20in%20Codex.html', '/Users/Local User/Downloads/.agents/plugins/marketplace.json'],
    ['file:///C:/A%20Folder/Open%20in%20Codex.html', 'C:\\A Folder\\.agents\\plugins\\marketplace.json'],
    ['https://example.test/Open%20in%20Codex.html', null],
  ];
  for (const [url, expected] of cases) {
    const ui = { open: { hidden: true }, instructions: {}, error: { hidden: true } };
    runInNewContext(script, { URL, location: new URL(url), document: { getElementById: (id) => ui[id] } });
    assert.equal(ui.open.hidden, expected === null);
    if (expected !== null) assert.equal(new URL(ui.open.href).searchParams.get('marketplacePath'), expected);
  }
});
