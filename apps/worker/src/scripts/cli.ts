import { closeDb } from '@timeline/db';
import { queue } from '@timeline/shared';
import { closeAllRedisConnections } from '@timeline/shared/redis';

export interface CliOption {
  /** Flag name without the leading dashes. */
  name: string;
  /** Text after `=`, or undefined for a bare `--flag`. */
  value: string | undefined;
  raw: string;
}

/** Arguments in order, so a later flag still overrides an earlier one. */
export function cliOptions(argv: readonly string[] = process.argv.slice(2)): CliOption[] {
  return argv.map((raw) => {
    const match = /^--([^=]+)(?:=(.*))?$/s.exec(raw);
    return match?.[1]
      ? { name: match[1], value: match[2], raw }
      : { name: '', value: undefined, raw };
  });
}

/** `Number.parseInt` semantics: a positive leading integer, otherwise null. */
export function positiveInt(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function exitWithUsage(message: string): never {
  console.error(message);
  process.exit(2);
}

/** Close everything a script may have opened; each close tolerates the others failing. */
export async function closeScriptResources(): Promise<void> {
  await queue.closeTimelineQueues().catch(() => undefined);
  await closeAllRedisConnections().catch(() => undefined);
  await closeDb().catch(() => undefined);
}

/**
 * Run a maintenance script: on failure log and exit non-zero, but only after
 * queues, Redis and the database are closed.
 */
export function runScript(label: string, main: () => Promise<void>): void {
  void (async () => {
    let failed = false;
    try {
      await main();
    } catch (err: unknown) {
      console.error(`[${label}] failed`, err);
      failed = true;
    } finally {
      await closeScriptResources();
    }
    if (failed) process.exit(1);
  })();
}
