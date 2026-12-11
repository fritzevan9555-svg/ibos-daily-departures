import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, symlink, mkdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareFile, validFilePath } from '../src/ibos-workspace-files.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ibos-files-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('upload preview binds bytes and identity, and commit stages only those bytes', async t => {
  const dir = await fixture(t), file = join(dir, 'receipt.txt');
  await writeFile(file, 'example');
  const preview = await prepareFile('upload', file, false);
  assert.equal(preview.stagedPath, undefined);
  assert.match(preview.change, /receipt\.txt/);
  assert.match(preview.change, /7/);
  assert.match(preview.change, /sha-?256/i);
  assert.match(preview.change, /automatic upload/i);
  const commit = await prepareFile('upload', file, true);
  assert.deepEqual(commit.identity, preview.identity);
  assert.notEqual(commit.stagedPath, file);
  assert.equal(await readFile(commit.stagedPath, 'utf8'), 'example');
  assert.equal((await stat(join(commit.stagedPath, '..'))).mode & 0o777, 0o700);
  await commit.cleanup();
  await assert.rejects(stat(commit.stagedPath));
  await writeFile(file, 'changed');
  assert.notDeepEqual((await prepareFile('upload', file, false)).identity, preview.identity);
});

test('invalid paths, symlink leaves, directories and oversized uploads fail', async t => {
  const dir = await fixture(t), file = join(dir, 'f'), link = join(dir, 'link');
  await writeFile(file, 'content');
  await symlink(file, link);
  assert.equal(validFilePath('relative'), false);
  assert.equal(validFilePath('/a\0b'), false);
  assert.equal(validFilePath('/' + 'a'.repeat(2000)), false);
  for (const path of [link, dir, join(dir, 'absent')]) await assert.rejects(prepareFile('upload', path, false));
  await writeFile(file, Buffer.alloc(20 * 1024 * 1024 + 1));
  await assert.rejects(prepareFile('upload', file, false));
});

test('export saves only a safe bounded name without overwrite, and cleans temporary data', async t => {
  const dir = await fixture(t), output = join(dir, 'output');
  await mkdir(output);
  const preview = await prepareFile('export', output, false);
  const commit = await prepareFile('export', output, true);
  assert.deepEqual(commit.identity, preview.identity);
  await writeFile(commit.stagedPath, 'exported');
  for (const name of ['../bad', '/bad', '.', '..', 'a\\b', '', 'a\n']) await assert.rejects(commit.publish(name));
  assert.deepEqual(await commit.publish('report.csv'), { path: join(output, 'report.csv'), name: 'report.csv', bytes: 8 });
  assert.equal(await readFile(join(output, 'report.csv'), 'utf8'), 'exported');
  await assert.rejects(commit.publish('report.csv'));
  await commit.cleanup();
  await assert.rejects(stat(commit.stagedPath));
});

test('export detects replaced destination and refuses symlink directories', async t => {
  const dir = await fixture(t), output = join(dir, 'output'), link = join(dir, 'link');
  await mkdir(output);
  await symlink(output, link);
  await assert.rejects(prepareFile('export', link, false));
  const commit = await prepareFile('export', output, true);
  await writeFile(commit.stagedPath, 'data');
  await rm(output, { recursive: true });
  await mkdir(output);
  await assert.rejects(commit.publish('report.csv'));
  await commit.cleanup();
});

test('rejects unsafe names, bidirectional characters, invalid unicode and ambiguous paths', async t => {
  const dir = await fixture(t), output = join(dir, 'output');
  await mkdir(output);
  assert.equal(validFilePath('/tmp/a\u202eb'), false);
  assert.equal(validFilePath('/tmp/a\ud800'), false);
  assert.equal(validFilePath('/tmp/../tmp'), false);
  const commit = await prepareFile('export', output, true);
  t.after(() => commit.cleanup());
  await writeFile(commit.stagedPath, 'data');
  for (const name of ['.secret', ' ', 'a:b', 'a?b', 'a\u2066b', 'a\ud800', 'last.', 'last ']) {
    await assert.rejects(commit.publish(name), name);
  }
});

test('rejects oversized exports and refuses symlink directories with trailing slashes', async t => {
  const dir = await fixture(t), output = join(dir, 'output'), link = join(dir, 'link');
  await mkdir(output);
  await symlink(output, link);
  await assert.rejects(prepareFile('export', link + '/', false));
  const commit = await prepareFile('export', output + '/', true);
  t.after(() => commit.cleanup());
  await writeFile(commit.stagedPath, Buffer.alloc(20 * 1024 * 1024 + 1));
  await assert.rejects(commit.publish('oversized.csv'));
  await assert.rejects(stat(join(output, 'oversized.csv')));
});

test('preview identifies the exact approved directory and publication returns that spelling', async t => {
  const dir = await fixture(t), output = join(dir, 'output');
  await mkdir(output);
  const commit = await prepareFile('export', output + '/', true);
  t.after(() => commit.cleanup());
  assert.ok(commit.change.includes(output + '/'));
  assert.equal(typeof commit.identity.dev, 'string');
  assert.equal(typeof commit.identity.ino, 'string');
  await writeFile(commit.stagedPath, 'data');
  assert.equal((await commit.publish('report.csv')).path, join(output, 'report.csv'));
});

test('ordinary hidden local upload files remain usable', async t => {
  const dir = await fixture(t), file = join(dir, '.receipt.txt');
  await writeFile(file, 'data');
  const fileInfo = await prepareFile('upload', file, true);
  t.after(() => fileInfo.cleanup());
  assert.equal(await readFile(fileInfo.stagedPath, 'utf8'), 'data');
});

test('export refuses existing symlinks and uses a private output mode for empty and multi-chunk files', async t => {
  const dir = await fixture(t), output = join(dir, 'output');
  await mkdir(output);
  const target = join(dir, 'existing');
  await writeFile(target, 'original');
  await symlink(target, join(output, 'link.csv'));
  const link = await prepareFile('export', output, true);
  await writeFile(link.stagedPath, 'replacement');
  await assert.rejects(link.publish('link.csv'));
  assert.equal(await readFile(target, 'utf8'), 'original');
  await link.cleanup();
  for (const data of [Buffer.alloc(0), Buffer.alloc(256 * 1024 + 1, 65)]) {
    const current = await prepareFile('export', output, true);
    await writeFile(current.stagedPath, data);
    const result = await current.publish(`data-${data.length}.csv`);
    assert.equal(result.bytes, data.length);
    assert.deepEqual(await readFile(result.path), data);
    assert.equal((await stat(result.path)).mode & 0o777, 0o600);
    await current.cleanup();
  }
});

test('commit rejects changed identity before staging and rejects ambiguous upload paths', async t => {
  const dir = await fixture(t), file = join(dir, 'receipt.txt');
  await writeFile(file, 'before');
  const preview = await prepareFile('upload', file, false);
  await writeFile(file, 'after');
  await assert.rejects(prepareFile('upload', file, true, preview.identity));
  await assert.rejects(prepareFile('upload', file + '/', true));
  assert.equal(validFilePath('//server/share/file'), false);
  const output = join(dir, 'output');
  await mkdir(output);
  const destination = await prepareFile('export', output, false);
  await rename(output, output + '.old');
  await mkdir(output);
  await assert.rejects(prepareFile('export', output, true, destination.identity));
});
