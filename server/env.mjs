import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Apply KEY=VALUE lines from a dotenv file.
 * Keys already present on `env` are left unchanged, so the process environment wins.
 */
export function loadDotEnv(filePath, env = process.env) {
  if (!filePath) return [];
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile()) return [];

  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const applied = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eq = body.indexOf('=');
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(env, key)) continue;
    env[key] = unquote(body.slice(eq + 1).trim());
    applied.push(key);
  }
  return applied;
}

// Importing this module loads repo-root .env. server/index.mjs imports it first so
// store.mjs and runner.mjs see those values when they read process.env.
loadDotEnv(path.join(ROOT_DIR, '.env'));
