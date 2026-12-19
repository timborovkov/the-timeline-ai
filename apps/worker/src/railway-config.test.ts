import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
interface RailwayConfig {
  build?: { builder?: string; dockerfilePath?: string };
  deploy: {
    preDeployCommand: string[];
    startCommand: string;
  };
}

describe('Railway worker config', () => {
  it.each(['../railway.json', '../railway.extract.json', '../../web/railway.json'])(
    '%s launches production commands without relying on a shell',
    (path) => {
      const config = JSON.parse(
        readFileSync(new URL(path, import.meta.url), 'utf8'),
      ) as RailwayConfig;
      for (const command of [config.deploy.startCommand, ...config.deploy.preDeployCommand]) {
        const args = command.split(' ');
        const executable = args.shift() ?? '';
        // Replace only the application entrypoint to avoid migrations or worker side effects.
        args.splice(-1, 1, '-e', 'console.log(process.env.NODE_ENV, !!process.versions.bun)');
        const result = spawnSync(executable, args, { encoding: 'utf8' });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe('production true');
      }
    },
  );

  it('forces Bun for the document-extract Railway start command', () => {
    const config = JSON.parse(
      readFileSync(new URL('../railway.extract.json', import.meta.url), 'utf8'),
    ) as RailwayConfig;

    expect(config.deploy.startCommand).toBe(
      'env NODE_ENV=production WORKER_MODE=document-extract bun --bun --no-env-file apps/worker/dist/extract-main.js',
    );
    expect(config.deploy.startCommand).not.toMatch(/\bnode\b/);
  });
});
