import { existsSync, readFileSync } from 'node:fs';

export interface EnvFileOptions {
  /** Throw when the file is missing instead of skipping it. */
  required: boolean;
  /** Let file values replace variables already set in the environment. */
  overwrite: boolean;
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** Load simple KEY=value lines; surrounding single or double quotes are removed. */
export function loadScriptEnvFile(path: string, options: EnvFileOptions): void {
  if (!existsSync(path)) {
    if (options.required) throw new Error(`Environment file not found: ${path}`);
    return;
  }
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const equals = trimmed.indexOf('=');
    if (equals === -1) continue;
    const key = trimmed.slice(0, equals).trim();
    if (!ENV_KEY.test(key)) continue;
    if (!options.overwrite && process.env[key] !== undefined) continue;
    process.env[key] = unquote(trimmed.slice(equals + 1).trim());
  }
}

function unquote(raw: string): string {
  return (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
    ? raw.slice(1, -1)
    : raw;
}
