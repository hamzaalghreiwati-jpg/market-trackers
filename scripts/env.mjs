// Minimal .env loader so local runs need no extra tooling.
// Variables that are already set in the environment win over the file.

import { readFileSync, existsSync } from 'node:fs';

export function loadDotEnv(file = '.env') {
  if (!existsSync(file)) return false;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return true;
}
