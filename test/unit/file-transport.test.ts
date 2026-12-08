import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { mkdtemp, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupTmpDirSync,
  createTempFiles,
  ensureTmpDir,
  readResult,
  toJsxSafeJson,
  writeJsx,
  writeParams,
} from '../../src/executor/file-transport.js';

// ─── helpers ────────────────────────────────────────────────────────────────

/** Collect temp dirs created by ensureTmpDir so we can clean up after tests. */
const createdDirs: string[] = [];

afterEach(() => {
  // Remove files created by ensureTmpDir
  cleanupTmpDirSync();
  // Also remove any dirs we tracked manually
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch { /* already gone */ }
  }
  createdDirs.length = 0;
  vi.restoreAllMocks();
});

// ─── ensureTmpDir + createTempFiles ─────────────────────────────────────────

describe('ensureTmpDir + createTempFiles', () => {
  it('ignores cleanup before initialization', () => {
    expect(() => cleanupTmpDirSync()).not.toThrow();
  });

  it('createTempFiles throws when ensureTmpDir has not been called', () => {
    expect(() => createTempFiles()).toThrow('Temp directory not initialized');
  });

  it('allocates unique temp paths with the platform runner extension', async () => {
    await ensureTmpDir();

    const files = createTempFiles();

    expect(files.id).toBeTruthy();
    expect(files.paramsPath).toContain(`params-${files.id}.json`);
    expect(files.scriptPath).toContain(`script-${files.id}.jsx`);
    expect(files.resultPath).toContain(`result-${files.id}.json`);

    // All paths share the same parent directory
    const dirs = [files.paramsPath, files.scriptPath, files.runnerPath, files.resultPath]
      .map((p) => path.dirname(p));
    expect(new Set(dirs).size).toBe(1);

    createdDirs.push(dirs[0]);
    const extension = process.platform === 'win32' ? '.ps1' : '.scpt';
    expect(path.basename(files.runnerPath)).toBe(`run-${files.id}${extension}`);
    expect(createTempFiles().id).not.toBe(files.id);
  });
});

// ─── writeParams ────────────────────────────────────────────────────────────

describe('writeParams', () => {
  let dir: string;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes an object as JSON', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'params.json');

    await writeParams(p, { foo: 'bar', num: 42 });

    const raw = readFileSync(p, 'utf-8');
    expect(JSON.parse(raw)).toEqual({ foo: 'bar', num: 42 });
  });

  it('writes an empty object for null, undefined, and empty params', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const file = path.join(dir, 'params.json');

    for (const params of [null, undefined, {}]) {
      await writeParams(file, params);
      expect.soft(JSON.parse(readFileSync(file, 'utf-8')), String(params)).toEqual({});
    }
  });

  // ExtendScript (ES3) の eval は文字列内の生の U+2028/U+2029 を行終端子として扱い
  // SyntaxError になる（実機確認済み）。Word/PDF からのコピペで混入する。
  it('escapes U+2028 / U+2029 so ExtendScript eval does not break', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'params.json');
    const contents = 'line1\u2028line2\u2029line3';

    await writeParams(p, { contents, nested: [{ name: '\u2028' }] });

    const raw = readFileSync(p, 'utf-8');
    expect(raw).not.toMatch(/[\u2028\u2029]/);
    expect(raw).toContain('\\u2028');
    expect(raw).toContain('\\u2029');
    // 値そのものは変わらない
    expect(JSON.parse(raw)).toEqual({ contents, nested: [{ name: '\u2028' }] });
  });
});

describe('toJsxSafeJson', () => {
  it('matches JSON.stringify when no line/paragraph separators are present', () => {
    const value = { a: 'テキスト', b: [1, 2], c: 'quote " and \\ backslash\n' };
    expect(toJsxSafeJson(value)).toBe(JSON.stringify(value));
  });
});

// ─── writeJsx ───────────────────────────────────────────────────────────────

describe('writeJsx', () => {
  let dir: string;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes BOM + jsxCode to file', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'script.jsx');
    const code = 'alert("hello");';

    await writeJsx(p, code);

    const raw = readFileSync(p, 'utf-8');
    expect(raw.charCodeAt(0)).toBe(0xFEFF); // BOM
    expect(raw.slice(1)).toBe(code);
  });

  it('BOM is present even for empty code', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'script.jsx');

    await writeJsx(p, '');

    const raw = readFileSync(p, 'utf-8');
    expect(raw).toBe('\uFEFF');
  });
});

// ─── readResult ─────────────────────────────────────────────────────────────

describe('readResult', () => {
  let dir: string;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads JSON from file without BOM', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'result.json');
    writeFileSync(p, JSON.stringify({ ok: true }), 'utf-8');

    const result = await readResult(p);

    expect(result).toEqual({ ok: true });
  });

  it('reads JSON from file with BOM prefix', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'result.json');
    writeFileSync(p, '\uFEFF' + JSON.stringify({ data: [1, 2, 3] }), 'utf-8');

    const result = await readResult(p);

    expect(result).toEqual({ data: [1, 2, 3] });
  });

  it('handles string JSON values', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ft-test-'));
    const p = path.join(dir, 'result.json');
    writeFileSync(p, '"hello"', 'utf-8');

    const result = await readResult(p);

    expect(result).toBe('hello');
  });
});

// ─── cleanupTmpDirSync ─────────────────────────────────────────────────────

describe('cleanupTmpDirSync', () => {
  it('removes the temp directory from disk during cleanup', async () => {
    await ensureTmpDir();
    const files = createTempFiles();
    const dir = path.dirname(files.paramsPath);

    expect(existsSync(dir)).toBe(true);
    cleanupTmpDirSync();

    // The directory is removed from disk
    expect(existsSync(dir)).toBe(false);
    // Note: cleanupTmpDirSync does not reset the internal tmpDir variable,
    // so createTempFiles still returns paths (pointing to a deleted dir).
    // This is by design — cleanupTmpDirSync is called at process exit.
    const files2 = createTempFiles();
    expect(files2.id).toBeTruthy();
  });
});
