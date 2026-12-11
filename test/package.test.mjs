import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const name = 'ibos-daily-departures';
const root = new URL('../', import.meta.url);
const plugin = new URL('plugins/' + name + '/', root);
const bundle = new URL('dist/ibos.mjs', plugin);
const readJson = async (url) => JSON.parse(await readFile(url, 'utf8'));
const runFile = promisify(execFile);

test('marketplace identifies one portable, local plugin', async () => {
  const packageManifest = await readJson(new URL('package.json', root));
  const lock = await readJson(new URL('package-lock.json', root));
  assert.equal(packageManifest.version, '0.5.0');
  assert.equal(lock.version, packageManifest.version);
  assert.equal(lock.packages[''].version, packageManifest.version);
  const marketplace = await readJson(new URL('.agents/plugins/marketplace.json', root));
  assert.equal(marketplace.name, 'ibos-tools');
  assert.equal(marketplace.interface.displayName, 'iBOS Tools');
  assert.deepEqual(marketplace.plugins, [{
    name,
    source: { source: 'local', path: './plugins/' + name },
    policy: { installation: 'AVAILABLE', authentication: 'ON_USE' },
    category: 'Business & Operations',
  }]);
  const manifest = await readJson(new URL('plugin.json', plugin));
  assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, packageManifest.version);
  assert.equal(manifest.extensions['com.openai'].requires_local_executor, true);
  assert.equal(manifest.extensions['com.openai'].interface.displayName, 'iBOS Daily Departures');
  const config = await readJson(new URL('mcp.json', plugin));
  assert.deepEqual(config.mcpServers, {
    [name]: {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/dist/ibos.mjs', 'mcp'],
      cwd: '${PLUGIN_ROOT}',
    },
  });
  await readFile(new URL('skills/ibos-daily-report/SKILL.md', plugin));
});

test('shipped notices cover all bundled runtime packages', async () => {
  const notices = await readFile(new URL('THIRD_PARTY_NOTICES.txt', plugin), 'utf8');
  assert.deepEqual([...notices.matchAll(/^(\S+)@\S+ — LICENSE$/gm)].map((entry) => entry[1]), [
    '@modelcontextprotocol/core', '@modelcontextprotocol/server', '@opentelemetry/api', 'zod',
  ]);
});

async function syntheticEgoBrowser() {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const [subcommand, flag, script] = process.argv.slice(2);
  if (subcommand !== 'nodejs' || flag !== '-e') throw new Error('Unexpected browser command');
  const date = '2040-02-29';
  const source = new URL('https://ibos.id/report_jadwal_harian?date=' + date);
  const fields = {
    '.card-header h2.mb-0': [{ textContent: '07:25' }],
    '.card-header .lh-sm > small': [{ textContent: 'Fable Wharf' }],
    '.card-header img[alt="Penumpang"]': [{
      parentElement: { querySelectorAll: () => [{ textContent: '3 / 19' }] },
    }],
  };
  const document = {
    querySelectorAll(selector) {
      if (selector === '#date') return [{ value: date, form: { method: 'get', querySelector: () => ({}) } }];
      if (selector === 'h3') return [{ textContent: 'Jadwal Harian' }];
      if (selector === '.card.h-100') return [{ querySelectorAll: (key) => fields[key] ?? [] }];
      return [];
    },
  };
  if (typeof script !== 'string') throw new Error('Missing browser script');
  await new AsyncFunction('taskSpace', 'console', script)(async () => ({
    page: () => ({
      async goto(url) {
        if (url !== source.href) throw new Error('Unexpected report path');
      },
      async waitForSelector(selector) {
        if (selector !== 'loc=css:.card.h-100 .card-header h2.mb-0 >> nth=0') {
          throw new Error('Unexpected readiness locator');
        }
      },
      async evaluate(readReportPage, input) {
        return readReportPage(input, document, source);
      },
    }),
    async finish() {},
  }), { log: (line) => process.stderr.write(line + '\n') });
}

function testStandaloneBundle(label, prepare) {
  test(`${label} runs independently and exposes the expected MCP tools`, { timeout: 10_000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'ibos-package-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const target = await prepare(directory);
    const env = { ...process.env };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    if (process.platform !== 'win32') {
      const script = '#!/usr/bin/env node\n(' + syntheticEgoBrowser.toString() +
        ')().catch((error) => { console.error(error.message); process.exitCode = 1; });\n';
      await writeFile(join(directory, 'ego-browser'), script, { mode: 0o700 });
      env.PATH = [directory, dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter);
    }
    const options = { cwd: directory, env, shell: false };

    const runReport = (date) => runFile(process.execPath, [target, 'report', date], options);
    await assert.rejects(runReport('2040-02-30'),
      (error) => error.code === 1 && /real calendar date/i.test(error.stderr));

    if (process.platform !== 'win32') {
      const report = await runReport('2040-02-29');
      assert.match(report.stdout, /\| 07:25 \| Fable Wharf \| 3 \| 19 \|/);
      assert.equal(report.stderr, '');
    }

    const child = spawn(process.execPath, [target, 'mcp'], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const closed = once(child, 'close');
    t.after(async () => {
      child.kill();
      await closed;
    });
    const stdout = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    const receive = async (id) => {
      const line = await stdout.next();
      assert.equal(line.done, false, 'MCP stdout closed early');
      const response = JSON.parse(line.value);
      assert.equal(response.id, id);
      assert.ifError(response.error);
      return response.result;
    };

    send({
      id: 1, method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'package-test', version: '1' } },
    });
    const init = await receive(1);
    assert.equal(init.serverInfo.name, name);
    assert.equal(init.serverInfo.version, '0.5.0');
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    const { tools } = await receive(2);
    assert.deepEqual(tools.map(({ name: toolName }) => toolName), [
      'list_live_departures',
      'list_ibos_admin_sections',
      'prepare_ibos_trip',
      'browse_ibos_admin',
      'inspect_ibos_form',
      'save_ibos_trip',
      'apply_ibos_admin_action',
      'open_ibos_workspace',
      'inspect_ibos_workspace',
      'operate_ibos_workspace',
      'handoff_ibos_workspace',
      'close_ibos_workspace',
      'search_ibos_admin',
      'apply_ibos_bulk_actions',
    ]);
    const reportTool = tools.find(({ name: toolName }) => toolName === 'list_live_departures');
    const adminTool = tools.find(({ name: toolName }) => toolName === 'list_ibos_admin_sections');
    const tripTool = tools.find(({ name: toolName }) => toolName === 'prepare_ibos_trip');
    const workspaceTool = tools.find(({ name: toolName }) => toolName === 'operate_ibos_workspace');
    const searchTool = tools.find(({ name: toolName }) => toolName === 'search_ibos_admin');
    const bulkTool = tools.find(({ name: toolName }) => toolName === 'apply_ibos_bulk_actions');
    assert.equal(reportTool.annotations.readOnlyHint, true);
    assert.equal(reportTool.inputSchema.properties.date.type, 'string');
    assert.ok(!reportTool.inputSchema.required?.includes('date'));
    assert.equal(adminTool.annotations.readOnlyHint, true);
    assert.equal(tripTool.annotations.readOnlyHint, false);
    assert.equal(tripTool.annotations.destructiveHint, false);
    assert.deepEqual(workspaceTool.inputSchema.properties.operation.enum, [
      'click', 'fill', 'select', 'check', 'press', 'accept_dialog', 'dismiss_dialog', 'upload', 'export',
    ]);
    assert.equal(searchTool.annotations.readOnlyHint, true);
    assert.equal(bulkTool.annotations.readOnlyHint, false);
    if (process.platform !== 'win32') {
      send({ id: 3, method: 'tools/call', params: { name: 'list_live_departures', arguments: { date: '2040-02-29' } } });
      const report = await receive(3);
      assert.ok(!report.isError, report.content[0].text);
      assert.deepEqual(report.structuredContent.departures, [{
        departureTime: '07:25', route: 'Fable Wharf', passengers: 3, capacity: 19,
      }]);
    }
    child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    assert.equal(stderr, '');
  });
}

testStandaloneBundle('The checked-in bundle', async (directory) => {
  const target = join(directory, 'ibos.mjs');
  await copyFile(bundle, target);
  return target;
});

for (const asset of [`${name}.mcpb`, `${name}.zip`]) {
  testStandaloneBundle(`The extracted ${asset} bundle`, async (directory) => {
    const artifacts = join(directory, 'artifacts');
    const extracted = join(directory, 'Extracted Plugin');
    await runFile('python3', [fileURLToPath(new URL('scripts/package-release.py', root)), '--output-dir', artifacts]);
    await runFile('python3', ['-m', 'zipfile', '-e', join(artifacts, asset), extracted]);
    return join(extracted, 'dist', 'ibos.mjs');
  });
}
