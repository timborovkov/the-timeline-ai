import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { getPath } from '@sentry/cli';

const required = ['SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SENTRY_PROJECT'];
const missing = required.filter((name) => !process.env[name]);

if (missing.length > 0) {
  console.log(
    `[sentry] skipping worker source-map upload; missing ${missing.join(', ')} at build time`,
  );
  process.exit(0);
}

const root = resolve(import.meta.dirname, '../../..');
const distDirs = ['apps/worker/dist', 'packages/shared/dist', 'packages/db/dist']
  .map((path) => resolve(root, path))
  .filter((path) => existsSync(path));

if (distDirs.length === 0) {
  console.log('[sentry] skipping worker source-map upload; no dist directories found');
  process.exit(0);
}

const target = `${process.env.SENTRY_ORG}/${process.env.SENTRY_PROJECT}`;
const releaseArgs = process.env.SENTRY_RELEASE ? ['--release', process.env.SENTRY_RELEASE] : [];

// Both commands fail when a directory holds no source maps.
for (const distDir of distDirs) {
  runSentryCli(['sourcemaps', 'inject', distDir]);
  runSentryCli(['sourcemaps', 'upload', ...releaseArgs, target, distDir]);
}

// The CLI ships as a script with a Node shebang; the build image only has Bun.
function runSentryCli(args) {
  const result = spawnSync(process.execPath, [getPath(), ...args], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, SENTRY_CLI_NO_TELEMETRY: '1' },
  });
  if (result.error) {
    console.error(`[sentry] failed to run sentry-cli: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
