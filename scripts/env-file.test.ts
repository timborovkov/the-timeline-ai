import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, it } from 'bun:test';

import { loadScriptEnvFile } from './env-file.js';

const KEYS = ['ENV_FILE_TEST_PLAIN', 'ENV_FILE_TEST_QUOTED', 'ENV_FILE_TEST_EXISTING'];
const dirs: string[] = [];

function envFile(body: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'env-file-test-'));
  dirs.push(dir);
  const file = path.join(dir, '.env');
  writeFileSync(file, body);
  return file;
}

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('loadScriptEnvFile', () => {
  const body = [
    '# comment',
    'ENV_FILE_TEST_PLAIN = plain ',
    'ENV_FILE_TEST_QUOTED="quoted value"',
    'ENV_FILE_TEST_EXISTING=from-file',
    'not a variable',
  ].join('\n');

  it('keeps variables that are already set unless asked to overwrite', () => {
    process.env.ENV_FILE_TEST_EXISTING = 'from-shell';
    loadScriptEnvFile(envFile(body), { required: true, overwrite: false });
    assert.equal(process.env.ENV_FILE_TEST_PLAIN, 'plain');
    assert.equal(process.env.ENV_FILE_TEST_QUOTED, 'quoted value');
    assert.equal(process.env.ENV_FILE_TEST_EXISTING, 'from-shell');

    loadScriptEnvFile(envFile(body), { required: true, overwrite: true });
    assert.equal(process.env.ENV_FILE_TEST_EXISTING, 'from-file');
  });

  it('throws for a missing required file and skips a missing optional one', () => {
    const missing = path.join(tmpdir(), 'env-file-test-missing', '.env');
    assert.throws(
      () => loadScriptEnvFile(missing, { required: true, overwrite: true }),
      /Environment file not found/u,
    );
    assert.doesNotThrow(() => loadScriptEnvFile(missing, { required: false, overwrite: true }));
  });
});
