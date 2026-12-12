/** Versioned native file operations constrained to authorized roots. Path and hash checks reduce races but are not an OS sandbox. */
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as p from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { sensitive } from './policy';
import { MEDIA_LIMIT, mediaType } from './media';
import { globMatcher, RegexSearch } from './safe-search';
import { IgnoreRules } from './core/ignore-rules';
import type { ChangeSnapshot } from './core/checkpoints';
export interface Mutation {
  path: string;
  expected: string;
  result: string | null;
  kind?: 'directory';
  mode?: number;
}
export const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const ignored = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.gradle',
  '.idea',
  '.next',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.turbo',
  '.cache',
  '.nuxt',
  '.svelte-kit',
  '.pytest_cache',
  '.mypy_cache',
  '.tox',
]);
/** Reject binary data and invalid UTF-8 rather than silently corrupting bytes during editing. */
function decodeText(data: Buffer) {
  if (data.includes(0)) throw Error('Binary file');
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw Error('Invalid UTF-8 text');
  }
}
/** Require each replacement to match exactly once, with CRLF fallback for Windows text files. */
export function applyReplacements(
  raw: string,
  edits: { oldText: string; newText: string; replaceAll?: boolean }[],
  counts?: number[],
) {
  let result = raw;
  for (const edit of edits) {
    let { oldText, newText } = edit;
    let at = result.indexOf(oldText);
    if (at < 0 && result.includes('\r\n')) {
      oldText = oldText.replace(/\r?\n/g, '\r\n');
      at = result.indexOf(oldText);
    }
    if (!oldText || at < 0 || (!edit.replaceAll && result.indexOf(oldText, at + 1) >= 0))
      throw Error('Each replacement must match exactly once');
    if (
      oldText.includes('\r\n') ||
      (!oldText.includes('\n') && result.includes('\r\n') && !/(?<!\r)\n/.test(result))
    )
      newText = newText.replace(/\r?\n/g, '\r\n');
    if (edit.replaceAll) {
      const parts = result.split(oldText);
      if (
        Buffer.byteLength(result) +
          (parts.length - 1) * (Buffer.byteLength(newText) - Buffer.byteLength(oldText)) >
        2_000_000
      )
        throw Error('Edited file exceeds limit');
      counts?.push(parts.length - 1);
      result = parts.join(newText);
    } else {
      if (
        Buffer.byteLength(result) + Buffer.byteLength(newText) - Buffer.byteLength(oldText) >
        2_000_000
      )
        throw Error('Edited file exceeds limit');
      counts?.push(1);
      result = result.slice(0, at) + newText + result.slice(at + oldText.length);
    }
  }
  if (Buffer.byteLength(result) > 2_000_000) throw Error('Edited file exceeds limit');
  return result;
}
function inside(root: string, target: string) {
  const rel = p.relative(root, target);
  return !p.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + p.sep);
}
export function globToRegex(glob: string): RegExp {
  const norm = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < norm.length; i++) {
    const c = norm[i];
    if (c === '*' && norm[i + 1] === '*') {
      re += norm[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += norm[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (/[.+^${}()|[\]\\]/.test(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp(re + '$', process.platform === 'win32' ? 'i' : '');
}
export class Workspace {
  private constructor(readonly root: string) {}
  static async open(root: string) {
    return new Workspace(await fs.realpath(root));
  }
  /** Validate relative paths and existing entries against root and sensitive-path restrictions. */
  async resolve(path: string, create = false, parents = false): Promise<string> {
    if (!path)
      throw Error('Path required: provide a path relative to the selected workspace root.');
    if (p.isAbsolute(path))
      throw Error(
        'Absolute paths are not accepted. Use a workspace-relative path such as src/index.ts; the selected workspace root is applied automatically.',
      );
    if (path.split(/[\\/]/).includes('..'))
      throw Error('Path blocked: parent-directory traversal is not allowed.');
    if (/[:\x00]/.test(path) || sensitive(path)) throw Error('Path blocked');
    const segments = path.split(/[\\/]/).filter((s) => s !== '.' && s !== '');
    if (
      segments.some(
        (s) =>
          /[. ]$/.test(s) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(s) ||
          /~\d+(?:\.|$)/.test(s),
      )
    )
      throw Error('Unsafe path alias');
    const target = p.resolve(this.root, path);
    if (!inside(this.root, target)) throw Error('Outside workspace');
    let current = this.root;
    const parts = p.relative(this.root, target).split(p.sep).filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      current = p.join(current, parts[i]);
      try {
        const info = await fs.lstat(current);
        if (info.isSymbolicLink() || (info.isFile() && info.nlink > 1))
          throw Error('Linked files are blocked');
        const real = await fs.realpath(current);
        if (!inside(this.root, real) || sensitive(p.relative(this.root, real)))
          throw Error('Path blocked');
      } catch (e) {
        if (
          create &&
          (e as NodeJS.ErrnoException).code === 'ENOENT' &&
          (parents || i === parts.length - 1)
        ) {
          if (i === parts.length - 1) return current;
          continue;
        }
        throw e;
      }
    }
    return target;
  }
  /** Bound reads on a single handle and revalidate its identity before returning bytes. Parent-directory races cannot be fully excluded without OS-level isolation. */
  private async readChecked(target: string, limit = 2_000_000) {
    const relative = p.relative(this.root, target);
    const checked = await this.resolve(relative);
    const before = await fs.lstat(checked);
    if (!before.isFile() || before.nlink > 1 || before.size > limit)
      throw Error('Not a readable regular file or exceeds limit');
    const flags =
      constants.O_RDONLY |
      (process.platform === 'win32'
        ? 0
        : (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const handle = await fs.open(checked, flags);
    const same = (a: typeof before, b: typeof before) =>
      a.dev === b.dev &&
      a.ino === b.ino &&
      a.birthtimeMs === b.birthtimeMs &&
      b.isFile() &&
      b.nlink === 1;
    try {
      const opened = await handle.stat();
      if (!same(before, opened) || opened.size > limit) throw Error('File changed; read it again');
      const buffer = Buffer.allocUnsafe(opened.size + 1);
      let bytes = 0;
      while (bytes < buffer.length) {
        const part = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
        if (!part.bytesRead) break;
        bytes += part.bytesRead;
      }
      const after = await handle.stat();
      const current = await fs.lstat(await this.resolve(relative));
      if (
        bytes > limit ||
        bytes !== opened.size ||
        !same(opened, after) ||
        !same(after, current) ||
        after.mtimeMs !== opened.mtimeMs ||
        after.ctimeMs !== opened.ctimeMs ||
        current.mtimeMs !== after.mtimeMs ||
        current.ctimeMs !== after.ctimeMs ||
        current.size !== bytes
      )
        throw Error('File changed; read it again');
      return buffer.subarray(0, bytes);
    } finally {
      await handle.close();
    }
  }
  async read(path: string, start = 1, count = 200) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000)
      throw Error('Not a readable text file or exceeds 2 MB');
    const data = await this.readChecked(target);
    if (data.includes(0)) throw Error('Binary file');
    const raw = decodeText(data);
    const parts = raw.split(/(\r\n|\n)/);
    const hasTrailingEol = parts.length > 1 && parts[parts.length - 1] === '';
    const totalLines = hasTrailingEol ? (parts.length - 1) / 2 : (parts.length + 1) / 2;
    const eol = raw.includes('\r\n') ? '\r\n' : '\n';
    const endLine = Math.min(totalLines, start - 1 + count);
    const sliceEnd = endLine === totalLines && hasTrailingEol ? parts.length : endLine * 2 - 1;
    const text = start - 1 < endLine ? parts.slice((start - 1) * 2, sliceEnd).join('') : '';
    return {
      path,
      hash: hash(data),
      start,
      totalLines,
      eol,
      text,
      nextLine: start - 1 + count < totalLines ? start + count : null,
    };
  }
  async list(path = '.', limit = 100) {
    const base = await this.resolve(path);
    const entries = await fs.readdir(base, { withFileTypes: true });
    const visible = entries
      .filter(
        (e) =>
          !ignored.has(e.name) &&
          !sensitive(p.relative(this.root, p.join(base, e.name))) &&
          !e.isSymbolicLink(),
      )
      .sort(
        (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
      );
    return {
      entries: visible
        .slice(0, limit)
        .map((e) => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' })),
      truncated: visible.length > limit,
    };
  }
  private async verifyEntry(target: string, relative: string, isDir: boolean): Promise<boolean> {
    if (sensitive(relative)) return false;
    try {
      const info = await fs.lstat(target);
      if (info.isSymbolicLink() || (!isDir && info.isFile() && info.nlink > 1)) return false;
      const real = await fs.realpath(target);
      return inside(this.root, real) && !sensitive(p.relative(this.root, real));
    } catch {
      return false;
    }
  }
  async find(
    pattern: string,
    path = '.',
    limit = 100,
    sort: 'path' | 'name' | 'modified' = 'path',
  ) {
    const base = await this.resolve(path);
    const files: string[] = [];
    const modified = new Map<string, number>();
    const add = async (relative: string, target: string) => {
      if (sort === 'modified') modified.set(relative, (await fs.stat(target)).mtimeMs);
      files.push(relative);
    };
    const ignores = new IgnoreRules(this);
    let scanned = 0,
      capped = false;
    const deadline = Date.now() + 3000;
    const isGlob = /[*?/]/.test(pattern);
    const matcher = isGlob ? globMatcher(pattern) : undefined;
    const needle = pattern.toLowerCase();
    const walk = async (dir: string): Promise<void> => {
      const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const e of entries) {
        if (scanned >= 4000 || Date.now() > deadline) {
          capped = true;
          return;
        }
        if (ignored.has(e.name) || sensitive(e.name) || e.isSymbolicLink()) continue;
        const target = p.join(dir, e.name);
        const relative = p.relative(this.root, target).replace(/\\/g, '/');
        if (e.isDirectory()) {
          if (
            (await this.verifyEntry(target, relative, true)) &&
            !(await ignores.ignored(target, true))
          )
            await walk(target);
          continue;
        }
        if (!e.isFile()) continue;
        scanned++;
        if (await ignores.ignored(target, false)) continue;
        const matched = matcher
          ? matcher.test(relative) || matcher.test(e.name)
          : relative.toLowerCase().includes(needle);
        if (matched && (await this.verifyEntry(target, relative, false)))
          await add(relative, target);
      }
    };
    const baseStat = await fs.stat(base);
    if (baseStat.isFile()) {
      const rel = p.relative(this.root, base).replace(/\\/g, '/');
      if (matcher ? matcher.test(rel) : rel.toLowerCase().includes(needle)) await add(rel, base);
    } else await walk(base);
    files.sort(
      (a, b) =>
        (sort === 'modified'
          ? (modified.get(b) || 0) - (modified.get(a) || 0)
          : sort === 'name'
            ? p.basename(a).localeCompare(p.basename(b))
            : 0) || a.localeCompare(b),
    );
    return { files: files.slice(0, limit), scanned, truncated: capped || files.length > limit };
  }
  async search(
    query: string,
    path = '.',
    limit = 40,
    options?: { regex?: boolean; caseSensitive?: boolean; glob?: string; excludeGlob?: string },
    signal?: AbortSignal,
  ) {
    const base = await this.resolve(path);
    const matches: { path: string; line: number; text: string }[] = [];
    const ignores = new IgnoreRules(this);
    let scanned = 0;
    let capped = false;
    const globRe = options?.glob ? globMatcher(options.glob) : undefined;
    const excludeRe = options?.excludeGlob ? globMatcher(options.excludeGlob) : undefined;
    const included = (relative: string) =>
      (!globRe || globRe.test(relative) || globRe.test(p.basename(relative))) &&
      (!excludeRe || (!excludeRe.test(relative) && !excludeRe.test(p.basename(relative))));
    const matcher = options?.regex ? new RegexSearch(query, !!options.caseSensitive) : undefined;
    const needle = options?.caseSensitive ? query : query.toLowerCase();
    const deadline = Date.now() + 3000;
    const scanFile = async (target: string, relative: string) => {
      const st = await fs.stat(target);
      if (st.size > 256_000) return;
      const data = await this.readChecked(target, 256_000);
      let raw: string;
      try {
        raw = decodeText(data);
      } catch {
        return;
      }
      scanned++;
      const lines = raw.split(/\r?\n/);
      signal?.throwIfAborted();
      if (matcher) {
        for (const i of await matcher.scan(lines, limit - matches.length, signal))
          matches.push({ path: relative, line: i + 1, text: lines[i].slice(0, 500) });
      } else
        for (let i = 0; i < lines.length && matches.length < limit; i++) {
          if (
            options?.caseSensitive
              ? lines[i].includes(needle)
              : lines[i].toLowerCase().includes(needle)
          )
            matches.push({ path: relative, line: i + 1, text: lines[i].slice(0, 500) });
        }
    };
    const walk = async (dir: string): Promise<void> => {
      const entries = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const e of entries) {
        if (signal?.aborted) signal.throwIfAborted();
        if (scanned >= 1500 || matches.length >= limit || Date.now() > deadline) {
          capped = true;
          return;
        }
        if (ignored.has(e.name) || sensitive(e.name) || e.isSymbolicLink()) continue;
        const target = p.join(dir, e.name);
        const relative = p.relative(this.root, target).replace(/\\/g, '/');
        if (e.isDirectory()) {
          if (
            (await this.verifyEntry(target, relative, true)) &&
            !(await ignores.ignored(target, true))
          )
            await walk(target);
          continue;
        }
        if (!e.isFile()) continue;
        if (await ignores.ignored(target, false)) continue;
        if (!included(relative)) continue;
        if (await this.verifyEntry(target, relative, false)) await scanFile(target, relative);
      }
    };
    try {
      const baseStat = await fs.stat(base);
      if (baseStat.isFile()) {
        const relative = p.relative(this.root, base).replace(/\\/g, '/');
        if (included(relative)) await scanFile(base, relative);
      } else await walk(base);
      return { matches, scanned, truncated: capped || matches.length >= limit };
    } finally {
      await matcher?.close();
    }
  }
  async editLines(path: string, expected: string, start: number, count: number, newText: string) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000) throw Error('File too large');
    const data = await this.readChecked(target);
    if (hash(data) !== expected) throw Error('File changed; read it again');
    const raw = decodeText(data);
    const lines = raw.match(/[^\n]*\n|[^\n]+$/g) || [];
    if (start < 1 || count < 1 || start - 1 + count > lines.length)
      throw Error('Line range outside file');
    const old = lines.slice(start - 1, start - 1 + count).join('');
    const eol = old.includes('\r\n')
      ? '\r\n'
      : old.includes('\n')
        ? '\n'
        : raw.includes('\r\n')
          ? '\r\n'
          : '\n';
    const normalized = newText.replace(/\r?\n/g, eol);
    const result =
      lines.slice(0, start - 1).join('') + normalized + lines.slice(start - 1 + count).join('');
    if (Buffer.byteLength(result) > 2_000_000) throw Error('Edited file exceeds limit');
    await this.commit(path, target, expected, result, st.mode);
    return { path, hash: hash(result), start, count };
  }
  async stat(path: string) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    return {
      path,
      kind: st.isDirectory() ? 'directory' : 'file',
      bytes: st.size,
      modified: st.mtime.toISOString(),
      ...(st.isFile() && st.size <= 2_000_000
        ? { hash: hash(await this.readChecked(target)) }
        : {}),
    };
  }
  async snapshotText(path: string, expected: string) {
    const target = await this.resolve(path),
      st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000) throw Error('File too large');
    const original = await this.readChecked(target);
    if (hash(original) !== expected) throw Error('File changed; read it again');
    return { path, target, expected, original, mode: st.mode, text: decodeText(original) };
  }
  async prepareContent(path: string, expected: string, transform: (text: string) => string) {
    const f = await this.snapshotText(path, expected),
      result = transform(f.text);
    if (result.includes('\0') || Buffer.byteLength(result) > 2_000_000)
      throw Error('Invalid text content or size');
    return { ...f, result, hash: hash(result) };
  }
  /** Validate the expected version and calculate the replacement before writing. */
  async prepareEdit(
    path: string,
    expected: string,
    edits: { oldText: string; newText: string; replaceAll?: boolean }[],
  ) {
    return this.prepareContent(path, expected, (text) => applyReplacements(text, edits));
  }
  /** Preflight every file. Roll back only matching written versions on failure; this is not a cross-file transaction. */
  async editMany(
    files: { path: string; hash: string; edits: { oldText: string; newText: string }[] }[],
    preview: boolean,
    check: () => Promise<void>,
    onApplied?: (files: Awaited<ReturnType<Workspace['prepareContent']>>[]) => string | undefined,
  ) {
    const prepared = [] as Awaited<ReturnType<Workspace['prepareEdit']>>[];
    for (const f of files) {
      await check();
      prepared.push(await this.prepareEdit(f.path, f.hash, f.edits));
    }
    return this.applyPrepared(prepared, preview, check, onApplied);
  }
  async applyPrepared(
    prepared: Awaited<ReturnType<Workspace['prepareContent']>>[],
    preview: boolean,
    check: () => Promise<void>,
    onApplied?: (files: Awaited<ReturnType<Workspace['prepareContent']>>[]) => string | undefined,
  ) {
    const total = prepared.reduce((n, f) => n + f.original.length + Buffer.byteLength(f.result), 0);
    if (total > 8_000_000) throw Error('Batch exceeds 8 MB preparation budget');
    const summary = prepared.map((f) => ({
      path: f.path,
      hash: f.hash,
      bytes: Buffer.byteLength(f.result),
    }));
    if (preview) return { preview: true, files: summary };
    const written: typeof prepared = [];
    try {
      for (const f of prepared) {
        await check();
        await this.commit(f.path, f.target, f.expected, f.result, f.mode);
        written.push(f);
      }
      const checkpoint = onApplied?.(prepared);
      return { files: summary, ...(checkpoint ? { checkpoint } : {}) };
    } catch (e) {
      const rollbackFailed: string[] = [];
      for (const f of written.reverse()) {
        try {
          await this.commit(f.path, f.target, f.hash, decodeText(f.original), f.mode);
        } catch {
          rollbackFailed.push(f.path);
        }
      }
      if (rollbackFailed.length)
        throw Error('Batch failed; rollback conflict: ' + rollbackFailed.join(', '));
      throw e;
    }
  }
  /** Plan an exact absent, text-file or directory state without following links. */
  private async prepareMutation(m: Mutation) {
    const target = await this.resolve(m.path, !m.expected, !m.expected);
    if (!p.relative(this.root, target)) throw Error('Workspace root cannot be changed');
    if (!m.expected) {
      try {
        await fs.lstat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return { target, before: '', mode: m.mode };
        throw error;
      }
      throw Error('Path already exists; changes conflict');
    }
    if (m.kind === 'directory') {
      const st = await fs.lstat(target);
      if (!st.isDirectory() || m.expected !== 'directory') throw Error('Directory changed');
      return { target, before: '', mode: st.mode };
    }
    const snap = await this.snapshotText(m.path, m.expected);
    return { target, before: snap.text, mode: snap.mode };
  }
  /** Preflight the complete set, then apply in order and roll back matching versions only. */
  async applyMutations(
    mutations: Mutation[],
    preview: boolean,
    check: () => Promise<void>,
    onApplied?: (changes: ChangeSnapshot[]) => string | undefined,
  ) {
    if (!mutations.length || mutations.length > 100) throw Error('Change set exceeds entry limit');
    await check();
    const plan: (Awaited<ReturnType<Workspace['prepareMutation']>> & { m: Mutation })[] = [];
    let budget = 0;
    for (const m of mutations) {
      const item = await this.prepareMutation(m);
      budget += Buffer.byteLength(item.before) + Buffer.byteLength(m.result ?? '');
      if (budget > 8_000_000) throw Error('Change set exceeds 8 MB preparation budget');
      plan.push({ m, ...item });
    }
    const keys = plan.map((f) => f.target.normalize('NFC').toLowerCase());
    if (new Set(keys).size !== keys.length) throw Error('Duplicate path in change set');
    if (
      plan.some(
        ({ m }) =>
          m.result !== null && (m.result.includes('\0') || Buffer.byteLength(m.result) > 2_000_000),
      )
    )
      throw Error('Edited file exceeds limit');
    if (
      plan.reduce(
        (n, f) => n + Buffer.byteLength(f.before) + Buffer.byteLength(f.m.result ?? ''),
        0,
      ) > 8_000_000
    )
      throw Error('Change set exceeds 8 MB preparation budget');
    const snapshots: ChangeSnapshot[] = plan.map(({ m, before, mode }) => ({
      path: m.path,
      before,
      beforeHash: m.expected,
      afterHash: m.result === null ? '' : m.kind ? 'directory' : hash(m.result),
      kind: m.kind,
      mode,
    }));
    const files = snapshots.map(({ path, beforeHash, afterHash, kind }) => ({
      path,
      beforeHash,
      afterHash,
      kind,
    }));
    if (preview) return { preview: true, files };
    const written: ChangeSnapshot[] = [];
    const apply = async (m: Mutation) => {
      const current = await this.prepareMutation(m);
      if (m.kind) {
        if (m.result === null) await fs.rmdir(current.target);
        else {
          const target = await this.resolve(m.path, true);
          await fs.mkdir(target, { mode: m.mode === undefined ? undefined : m.mode & 0o777 });
        }
      } else if (m.result === null) {
        await this.remove(m.path, m.expected);
      } else if (!m.expected) {
        const target = await this.resolve(m.path, true);
        await fs.writeFile(target, m.result, {
          flag: 'wx',
          mode: m.mode === undefined ? undefined : m.mode & 0o777,
        });
      } else {
        await this.commit(m.path, current.target, m.expected, m.result, current.mode!);
      }
    };
    try {
      for (let i = 0; i < mutations.length; i++) {
        await check();
        await apply(mutations[i]);
        written.push(snapshots[i]);
      }
      const checkpoint = onApplied?.(snapshots);
      return { files, ...(checkpoint ? { checkpoint } : {}) };
    } catch (error) {
      const failures: string[] = [];
      for (const c of written.reverse()) {
        try {
          await apply({
            path: c.path,
            expected: c.afterHash,
            result: c.beforeHash ? c.before : null,
            kind: c.kind,
            mode: c.mode,
          });
        } catch {
          failures.push(c.path);
        }
      }
      if (failures.length)
        throw Error('Change set failed; rollback conflict: ' + failures.join(', '));
      throw error;
    }
  }
  /** Bounded text-only recursive removal plan. Protected or linked entries fail closed. */
  async planDirectoryDelete(path: string) {
    const base = await this.resolve(path);
    if (!p.relative(this.root, base)) throw Error('Workspace root cannot be deleted');
    const mutations: Mutation[] = [];
    let entries = 0,
      bytes = 0;
    const visit = async (target: string) => {
      const relative = p.relative(this.root, target).split(p.sep).join('/');
      if (++entries > 100) throw Error('Directory exceeds 100 entry limit');
      const checked = await this.resolve(relative);
      const st = await fs.lstat(checked);
      if (st.isDirectory()) {
        const names: string[] = [];
        for await (const item of await fs.opendir(checked)) {
          names.push(item.name);
          if (entries + names.length > 100) throw Error('Directory exceeds 100 entry limit');
        }
        for (const name of names.sort()) await visit(p.join(checked, name));
        mutations.push({ path: relative, expected: 'directory', result: null, kind: 'directory' });
      } else {
        if (!st.isFile() || st.size > 2_000_000 || (bytes += st.size) > 8_000_000)
          throw Error('Directory exceeds text snapshot budget');
        const data = await this.readChecked(checked);
        if (data.length > 2_000_000 || data.length !== st.size) throw Error('File changed; retry');
        decodeText(data);
        mutations.push({ path: relative, expected: hash(data), result: null });
      }
    };
    if (!(await fs.lstat(base)).isDirectory()) throw Error('Not a directory');
    await visit(base);
    return { hash: hash(JSON.stringify(mutations)), mutations };
  }
  async write(path: string, expected: string, content: string) {
    const snap = await this.snapshotText(path, expected);
    if (content.includes('\0') || Buffer.byteLength(content) > 2_000_000)
      throw Error('Invalid text content or size');
    await this.commit(path, await this.resolve(path), expected, content, snap.mode);
    return { path, hash: hash(content) };
  }
  async replace(
    path: string,
    expected: string,
    oldText: string,
    newText: string,
    replaceAll = false,
  ) {
    return this.replaceMany(path, expected, [{ oldText, newText, replaceAll }]);
  }
  async replaceMany(
    path: string,
    expected: string,
    edits: { oldText: string; newText: string; replaceAll?: boolean }[],
  ) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000) throw Error('File too large');
    const data = await this.readChecked(target);
    if (hash(data) !== expected) throw Error('File changed; read it again');
    if (data.includes(0)) throw Error('Binary file');
    const counts: number[] = [];
    const result = applyReplacements(decodeText(data), edits, counts);
    await this.commit(path, target, expected, result, st.mode);
    return {
      path,
      hash: hash(result),
      edits: edits.length,
      replacements: counts.reduce((a, b) => a + b, 0),
    };
  }
  async append(path: string, expected: string, content: string) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000) throw Error('File too large');
    const data = await this.readChecked(target);
    if (hash(data) !== expected) throw Error('File changed; read it again');
    if (data.includes(0)) throw Error('Binary file');
    const result = decodeText(data) + content;
    if (Buffer.byteLength(result) > 2_000_000) throw Error('Edited file exceeds limit');
    await this.commit(path, target, expected, result, st.mode);
    return { path, hash: hash(result) };
  }
  /** Write a same-directory temporary file, revalidate the original hash and rename into place. External races remain possible. */
  private async commit(
    path: string,
    target: string,
    expected: string,
    result: string,
    mode: number,
  ) {
    if (result.includes('\0') || Buffer.byteLength(result) > 2_000_000)
      throw Error('Invalid text content or size');
    const temp = p.join(p.dirname(target), '.devbridge-write-' + randomUUID());
    try {
      await fs.writeFile(temp, result, { flag: 'wx', mode: mode & 0o777 });
      for (let attempt = 0; ; attempt++) {
        await this.resolve(path);
        if (hash(await this.readChecked(target)) !== expected)
          throw Error('File changed; read it again');
        try {
          await fs.rename(temp, target);
          break;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (
            process.platform === 'win32' &&
            attempt < 4 &&
            (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')
          ) {
            await new Promise((r) => setTimeout(r, 30 * 2 ** attempt));
            continue;
          }
          throw e;
        }
      }
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  /** Use exclusive creation to avoid overwriting an existing file. */
  async create(path: string, content: string, parents = false) {
    const target = await this.resolve(path, true, parents);
    if (parents) {
      await fs.mkdir(p.dirname(target), { recursive: true });
      await this.resolve(path, true);
    }
    await fs.writeFile(target, content, { flag: 'wx' });
    return { path, hash: hash(content) };
  }
  async mkdir(path: string) {
    const target = await this.resolve(path, true);
    await fs.mkdir(target);
    return { path, created: true };
  }
  async media(path: string) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile()) throw Error('Not a file');
    const mimeType = mediaType(target);
    if (!mimeType) throw Error('Unsupported media type');
    if (st.size > MEDIA_LIMIT) throw Error('Media file exceeds 4 MB');
    const data = await this.readChecked(target, MEDIA_LIMIT);
    return {
      kind: 'media' as const,
      path,
      file: target,
      mimeType,
      base64: data.toString('base64'),
      bytes: data.length,
    };
  }
  async remove(path: string, expected: string) {
    const target = await this.resolve(path);
    const st = await fs.stat(target);
    if (!st.isFile() || st.size > 2_000_000) throw Error('Not a supported file');
    const data = await this.readChecked(target);
    if (hash(data) !== expected) throw Error('File changed; read it again');
    await fs.unlink(target);
    return { path, deleted: true };
  }
}
