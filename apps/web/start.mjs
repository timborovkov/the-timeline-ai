import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appRoot = dirname(fileURLToPath(import.meta.url));
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 };
// `bun --bun` keeps the migration child on the Bun runtime.
const bunRuntimeArgs = ['--bun', '--no-env-file'];

let currentChild;
let receivedSignal;

// Only the migration runs as a child. These handlers forward a stop signal to
// it and are removed before the server loads, so its own shutdown applies.
const signalHandlers = Object.keys(SIGNAL_EXIT_CODES).map((signal) => {
  const handler = () => {
    receivedSignal = signal;
    if (currentChild && !currentChild.killed) {
      currentChild.kill(signal);
      return;
    }
    process.exit(SIGNAL_EXIT_CODES[signal]);
  };
  process.on(signal, handler);
  return [signal, handler];
});

async function run(command, args) {
  return await new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    currentChild = child;
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (currentChild === child) currentChild = undefined;
      if (signal) {
        resolvePromise({ code: SIGNAL_EXIT_CODES[signal] ?? 1, signal });
        return;
      }
      resolvePromise({ code: code ?? 1, signal: undefined });
    });
  });
}

function firstExisting(paths) {
  const match = paths.find((path) => existsSync(path));
  if (!match) throw new Error(`none of these paths exist: ${paths.join(', ')}`);
  return match;
}

const migratePath = firstExisting([
  resolve(appRoot, '../../packages/db/dist/migrate.js'),
  resolve(appRoot, 'packages/db/dist/migrate.js'),
]);
const serverPath = firstExisting([
  resolve(appRoot, 'server.js'),
  resolve(appRoot, '.next/standalone/apps/web/server.js'),
]);

const migrationResult = await run(process.execPath, [...bunRuntimeArgs, migratePath]);
if (migrationResult.code !== 0 || receivedSignal) {
  process.exit(receivedSignal ? SIGNAL_EXIT_CODES[receivedSignal] : migrationResult.code);
}
for (const [signal, handler] of signalHandlers) process.off(signal, handler);
// Run the server in this process rather than as a second Bun runtime: an idle
// wrapper process kept alive for the server's lifetime costs memory for nothing.
await import(pathToFileURL(resolve(appRoot, 'redact-request-warnings.mjs')).href);
await import(pathToFileURL(serverPath).href);
