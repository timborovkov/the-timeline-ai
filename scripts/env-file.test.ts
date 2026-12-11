import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadScriptEnvFile } from './env-file.js';

const dir = mkdtempSync(path.join(tmpdir(), 'env-file-test-'));
const file = path.join(dir, '.env');
writeFileSync(
  file,
  [
    '# comment',
    'ENV_FILE_TEST_PLAIN = plain ',
    'ENV_FILE_TEST_QUOTED="quoted value"',
    'ENV_FILE_TEST_EXISTING=from-file',
    'not a variable',
  ].join('\n'),
);

try {
  process.env.ENV_FILE_TEST_EXISTING = 'from-shell';
  loadScriptEnvFile(file, { required: true, overwrite: false });
  assert.equal(process.env.ENV_FILE_TEST_PLAIN, 'plain');
  assert.equal(process.env.ENV_FILE_TEST_QUOTED, 'quoted value');
  assert.equal(process.env.ENV_FILE_TEST_EXISTING, 'from-shell');

  loadScriptEnvFile(file, { required: true, overwrite: true });
  assert.equal(process.env.ENV_FILE_TEST_EXISTING, 'from-file');

  const missing = path.join(dir, 'missing.env');
  assert.throws(
    () => loadScriptEnvFile(missing, { required: true, overwrite: true }),
    /Environment file not found/u,
  );
  assert.doesNotThrow(() => loadScriptEnvFile(missing, { required: false, overwrite: true }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('env-file: ok');
