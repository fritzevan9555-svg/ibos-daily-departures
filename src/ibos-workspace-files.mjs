import { constants } from 'node:fs';
import { access, lstat, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const MAX_BYTES = 20 * 1024 * 1024;
const noFollow = constants.O_NOFOLLOW ?? 0;
const nonBlock = constants.O_NONBLOCK ?? 0;
const directoryOnly = constants.O_DIRECTORY ?? 0;
const big = { bigint: true };
const leafPath = path => path.length > 1 ? path.replace(/\/+$/, '') : path;

export function validFilePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 2000 &&
    isAbsolute(value) && !value.startsWith('//') && value.isWellFormed() &&
    !/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(value) &&
    !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value);
}

// Keep this function self-contained for use in the browser CLI script.
export function validDownloadName(name) {
  return typeof name === 'string' && name.length > 0 && !name.startsWith('.') &&
    name.trim().length > 0 && !/[. ]$/.test(name) && name.isWellFormed() &&
    Buffer.byteLength(name, 'utf8') <= 255 &&
    !/[\\/:<>"|?*\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(name);
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function inspectPath(value, kind) {
  if (!validFilePath(value)) throw new Error('Invalid path');
  const leaf = await lstat(leafPath(value), big);
  if (leaf.isSymbolicLink() || !(kind === 'upload' ? leaf.isFile() : leaf.isDirectory())) throw new Error('Invalid file type');
  const resolved = await realpath(value);
  await access(value, kind === 'upload' ? constants.R_OK : constants.W_OK);
  const handle = await open(leafPath(value), constants.O_RDONLY | noFollow | nonBlock | (kind === 'export' ? directoryOnly : 0));
  try {
    const info = await handle.stat(big);
    if (!sameFile(leaf, info) || !(kind === 'upload' ? info.isFile() : info.isDirectory()) ||
        !sameFile(info, await stat(resolved, big)) || resolved !== await realpath(value)) throw new Error('Path changed');
    return { handle, info, resolved };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function sameDirectory(value, resolved, expected, handle) {
  const leaf = await lstat(leafPath(value), big);
  if (leaf.isSymbolicLink() || !leaf.isDirectory() || await realpath(value) !== resolved ||
      !sameFile(leaf, expected) || !sameFile(await handle.stat(big), expected) ||
      !sameFile(await stat(resolved, big), expected)) throw new Error('Directory changed');
}

export async function prepareFile(operation, value, commit = false, expectedIdentity) {
  if (!['upload', 'export'].includes(operation) || typeof commit !== 'boolean' ||
      (operation === 'upload' && typeof value === 'string' && value.endsWith('/'))) throw new Error('Invalid operation');
  const { handle, info, resolved } = await inspectPath(value, operation);
  let temp;
  let closed = false;
  const cleanup = async () => {
    try {
      if (!closed) { closed = true; await handle.close(); }
    } finally {
      if (temp) {
        await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        temp = undefined;
      }
    }
  };
  try {
    const identity = { path: value, realpath: resolved, dev: info.dev.toString(), ino: info.ino.toString() };
    if (operation === 'upload') {
      const name = basename(value);
      if (!name || name === '.' || name === '..' || Buffer.byteLength(name, 'utf8') > 255 ||
          info.size > BigInt(MAX_BYTES) || info.size < 0n) throw new Error('Invalid file');
      // The same opened handle supplies both digest and staged bytes.
      const buffer = Buffer.alloc(Number(info.size) + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const bytes = buffer.subarray(0, offset);
      const after = await handle.stat(big);
      if (BigInt(bytes.length) !== info.size || !sameFile(info, after) || after.size !== info.size ||
          after.mtimeNs !== info.mtimeNs || after.ctimeNs !== info.ctimeNs ||
          !sameFile(await lstat(leafPath(value), big), info) || await realpath(value) !== resolved) throw new Error('File changed');
      identity.size = bytes.length;
      identity.mtimeNs = info.mtimeNs.toString();
      identity.ctimeNs = info.ctimeNs.toString();
      identity.sha256 = createHash('sha256').update(bytes).digest('hex');
      if (expectedIdentity !== undefined && !isDeepStrictEqual(identity, expectedIdentity)) throw new Error('File changed');
      const change = `Attach ${name} (${bytes.length} bytes, SHA-256 ${identity.sha256}). Attaching may trigger an automatic upload. Form submission requires separate approval.`;
      let stagedPath;
      if (commit) {
        temp = await mkdtemp(join(tmpdir(), 'ibos-workspace-'));
        stagedPath = join(temp, name);
        const staged = await open(stagedPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o600);
        try { await staged.writeFile(bytes); } finally { await staged.close(); }
      }
      if (!commit) await cleanup();
      return { identity, change, stagedPath, cleanup };
    }
    if (expectedIdentity !== undefined && !isDeepStrictEqual(identity, expectedIdentity)) throw new Error('Directory changed');
    const change = `Save the downloaded file in ${value}. Existing files will not be overwritten.`;
    let stagedPath;
    if (commit) {
      temp = await mkdtemp(join(tmpdir(), 'ibos-workspace-'));
      stagedPath = join(temp, 'download');
    } else await cleanup();
    const publish = async name => {
      if (!commit || closed || !validDownloadName(name)) throw new Error('Invalid download name');
      const approvedPath = join(value, name);
      if (!validFilePath(approvedPath)) throw new Error('Invalid export path');
      await sameDirectory(value, resolved, info, handle);
      const download = await open(stagedPath, constants.O_RDONLY | noFollow | nonBlock);
      try {
        const file = await download.stat(big);
        if (!file.isFile() || file.size < 0n || file.size > BigInt(MAX_BYTES) ||
            !sameFile(file, await lstat(stagedPath, big))) throw new Error('Invalid download');
        const path = join(resolved, name);
        const output = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow | nonBlock, 0o600);
        try {
          const created = await output.stat(big);
          await sameDirectory(value, resolved, info, handle);
          const observed = await lstat(path, big);
          if (!created.isFile() || !observed.isFile() || !sameFile(created, observed)) throw new Error('Destination changed');
          const buffer = Buffer.alloc(64 * 1024);
          let offset = 0;
          while (offset < Number(file.size)) {
            const { bytesRead } = await download.read(buffer, 0, Math.min(buffer.length, Number(file.size) - offset), offset);
            if (!bytesRead) throw new Error('Download changed');
            let written = 0;
            while (written < bytesRead) {
              const result = await output.write(buffer, written, bytesRead - written, offset + written);
              if (!result.bytesWritten) throw new Error('Unable to save download');
              written += result.bytesWritten;
            }
            offset += bytesRead;
          }
          const after = await download.stat(big);
          const saved = await output.stat(big);
          const latest = await lstat(path, big);
          if (!sameFile(created, saved) || !sameFile(saved, latest) || !latest.isFile() || saved.size !== file.size ||
              !sameFile(file, after) || after.size !== file.size || after.mtimeNs !== file.mtimeNs ||
              after.ctimeNs !== file.ctimeNs) throw new Error('Download changed');
          await sameDirectory(value, resolved, info, handle);
          return { path: approvedPath, name, bytes: Number(file.size) };
        } finally { await output.close(); }
      } finally { await download.close(); }
    };
    return { identity, change, stagedPath, cleanup, publish };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
