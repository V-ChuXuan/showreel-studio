import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkLaunchConfig, loadGitTree, loadWorkingTree } from './check-launch-config.mjs';
import { loadDotEnv } from '../server/env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INITIAL = '0dbd8a9';

const ENV_STUB = `import path from 'node:path';
export function loadDotEnv(filePath, env = process.env) {
  return [];
}
loadDotEnv(path.join(path.resolve('.'), '.env'));
`;

function repairInitialRelease(tree) {
  const files = { ...tree.files };
  files['README.md'] = files['README.md'].replaceAll('5188', '5178');
  files['.env.example'] = files['.env.example'].replace(/^PORT=/m, 'CONSOLE_API_PORT=');
  files['server/env.mjs'] = ENV_STUB;
  files['server/index.mjs'] = `import './env.mjs';\n${files['server/index.mjs']}`;
  return { files };
}

test('initial release launch config is rejected', () => {
  const tree = loadGitTree(INITIAL, ROOT);
  assert.equal(JSON.parse(tree.files['package.json']).version, '0.2.0');
  assert.equal(tree.files['server/env.mjs'], null);
  const errors = checkLaunchConfig(tree);
  const text = errors.join('\n');
  assert.match(text, /frontend default port is 5188/);
  assert.match(text, /5178/);
  assert.match(text, /http:\/\/127\.0\.0\.1:5188\//);
  assert.match(text, /rename PORT to CONSOLE_API_PORT/);
  assert.match(text, /server\/env\.mjs is missing/);
  assert.equal(
    errors.some((error) => error.includes('API default port')),
    false,
    'the API port already agrees at 5189 and must not be flagged',
  );
  assert.equal(errors.some((error) => error.includes('vite.config.ts sets port')), false);
});

test('the same initial release passes once the launch config is repaired', () => {
  const errors = checkLaunchConfig(repairInitialRelease(loadGitTree(INITIAL, ROOT)));
  assert.deepEqual(errors, []);
});

test('working tree launch config matches the process', () => {
  const errors = checkLaunchConfig(loadWorkingTree(ROOT));
  assert.deepEqual(errors, [], errors.join('\n\n'));
});

test('a vite port that drifts from package.json is rejected', () => {
  const tree = repairInitialRelease(loadGitTree(INITIAL, ROOT));
  tree.files['vite.config.ts'] = tree.files['vite.config.ts'].replace('port: 5178', 'port: 3000');
  const text = checkLaunchConfig(tree).join('\n');
  assert.match(text, /vite\.config\.ts sets port: 3000/);
  assert.match(text, /Fix: set vite\.config\.ts port to 5178/);
});

test('putting PORT back into .env.example is rejected', () => {
  const tree = repairInitialRelease(loadGitTree(INITIAL, ROOT));
  tree.files['.env.example'] = tree.files['.env.example'].replace(
    'CONSOLE_API_PORT=5189',
    'PORT=5189',
  );
  const text = checkLaunchConfig(tree).join('\n');
  assert.match(text, /rename PORT to CONSOLE_API_PORT/);
});

test('dropping the env import is rejected', () => {
  const tree = repairInitialRelease(loadGitTree(INITIAL, ROOT));
  tree.files['server/index.mjs'] = tree.files['server/index.mjs'].replace("import './env.mjs';\n", '');
  const text = checkLaunchConfig(tree).join('\n');
  assert.match(text, /first import is 'node:http'/);
  assert.match(text, /import '\.\/env\.mjs'/);
});

test('loadDotEnv applies new keys and leaves existing environment variables in place', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'showreel-env-'));
  const file = path.join(dir, '.env');
  fs.writeFileSync(
    file,
    '\uFEFF# comment\r\n\r\nCONSOLE_API_PORT=5999\r\nPORT=1\r\nexport FFMPEG_BIN_DIR="/opt/ffmpeg"\r\nALREADY=from-file\r\nnot a pair\r\n',
  );
  const env = { ALREADY: 'from-shell' };
  const applied = loadDotEnv(file, env);
  assert.deepEqual(applied, ['CONSOLE_API_PORT', 'PORT', 'FFMPEG_BIN_DIR']);
  assert.equal(env.CONSOLE_API_PORT, '5999');
  assert.equal(env.PORT, '1');
  assert.equal(env.FFMPEG_BIN_DIR, '/opt/ffmpeg');
  assert.equal(env.ALREADY, 'from-shell');
  assert.deepEqual(loadDotEnv(path.join(dir, 'missing.env'), {}), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('importing server/env.mjs loads the repo .env file', () => {
  const envPath = path.join(ROOT, '.env');
  assert.equal(fs.existsSync(envPath), false, 'a real .env must not be overwritten by this test');
  fs.writeFileSync(envPath, 'SHOWREEL_ENV_LOAD_PROBE=from-file\nCONSOLE_API_PORT=5999\n');
  const script = `
    import './server/env.mjs';
    process.stdout.write(JSON.stringify({
      probe: process.env.SHOWREEL_ENV_LOAD_PROBE ?? null,
      port: process.env.CONSOLE_API_PORT ?? null,
    }));
  `;
  try {
    const unset = { ...process.env };
    delete unset.SHOWREEL_ENV_LOAD_PROBE;
    delete unset.CONSOLE_API_PORT;
    const loaded = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      encoding: 'utf8',
      env: unset,
    });
    assert.deepEqual(JSON.parse(loaded), { probe: 'from-file', port: '5999' });

    const preset = { ...unset, SHOWREEL_ENV_LOAD_PROBE: 'from-shell', CONSOLE_API_PORT: '5201' };
    const kept = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      encoding: 'utf8',
      env: preset,
    });
    assert.deepEqual(JSON.parse(kept), { probe: 'from-shell', port: '5201' });
  } finally {
    fs.rmSync(envPath, { force: true });
  }
});
