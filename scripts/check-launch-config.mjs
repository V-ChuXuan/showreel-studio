import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ROOT_FILES = ['package.json', 'vite.config.ts', 'README.md', '.env.example'];

function readOptional(root, file) {
  const abs = path.join(root, file);
  if (!fs.existsSync(abs)) return null;
  return fs.readFileSync(abs, 'utf8');
}

function walkMjs(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walkMjs(abs));
    else if (entry.isFile() && entry.name.endsWith('.mjs')) found.push(abs);
  }
  return found;
}

export function loadWorkingTree(root = ROOT) {
  const files = {};
  for (const file of ROOT_FILES) files[file] = readOptional(root, file);
  const serverDir = path.join(root, 'server');
  if (fs.existsSync(serverDir)) {
    for (const abs of walkMjs(serverDir)) {
      const rel = path.relative(root, abs).split(path.sep).join('/');
      files[rel] = fs.readFileSync(abs, 'utf8');
    }
  }
  if (!Object.prototype.hasOwnProperty.call(files, 'server/env.mjs')) files['server/env.mjs'] = null;
  return { files };
}

function readGitFile(root, rev, file) {
  try {
    return execFileSync('git', ['show', `${rev}:${file}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

export function loadGitTree(rev, root = ROOT) {
  const listed = execFileSync('git', ['ls-tree', '-r', '--name-only', rev], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const files = {};
  for (const file of listed.split('\n')) {
    if (!file) continue;
    const wanted =
      ROOT_FILES.includes(file) || (file.startsWith('server/') && file.endsWith('.mjs'));
    if (!wanted) continue;
    files[file] = readGitFile(root, rev, file);
  }
  if (!Object.prototype.hasOwnProperty.call(files, 'server/env.mjs')) files['server/env.mjs'] = null;
  return { files };
}

function scriptPort(script, label) {
  if (typeof script !== 'string' || script.trim() === '') {
    return {
      error: `${label} is missing. Fix: set it to a command with a single --port <number> flag.`,
    };
  }
  const matches = [...script.matchAll(/(?:^|\s)--port(?:=|\s+)(\d+)\b/g)];
  if (matches.length !== 1) {
    return {
      error: `${label} must include exactly one --port <number> (found ${matches.length} in \`${script}\`). Fix: keep a single --port flag.`,
    };
  }
  return { port: Number(matches[0][1]) };
}

function firstImportSpecifier(source) {
  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      continue;
    }
    if (!trimmed.startsWith('import ')) continue;
    const match = trimmed.match(/^import\s+(?:[\w$*,\s{}]+\s+from\s+)?['"]([^'"]+)['"]/);
    return match?.[1] ?? null;
  }
  return null;
}

function collectEnvReads(files) {
  const names = new Set();
  for (const [file, source] of Object.entries(files)) {
    if (!file.startsWith('server/') || !file.endsWith('.mjs') || typeof source !== 'string') continue;
    for (const match of source.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      names.add(match[1]);
    }
  }
  return names;
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseEnvAssignments(source) {
  const assignments = [];
  for (const raw of source.split('\n')) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const commented = trimmed.startsWith('#');
    const body = commented ? trimmed.replace(/^#\s?/, '') : trimmed;
    const match = body.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    assignments.push({ key: match[1], value: unquote(match[2].trim()), commented });
  }
  return assignments;
}

function envLoaderProblems(indexSource, envSource) {
  if (envSource == null) {
    return [
      "server/env.mjs is missing, so `cp .env.example .env` never reaches the process. Fix: add server/env.mjs that calls loadDotEnv(path.join(ROOT_DIR, '.env')) at import time without overriding existing environment variables, and make `import './env.mjs';` the first import in server/index.mjs (store.mjs and runner.mjs read process.env while they evaluate).",
    ];
  }
  const problems = [];
  if (!/export function loadDotEnv\s*\(/.test(envSource)) {
    problems.push(
      'server/env.mjs must export function loadDotEnv(filePath, env). Fix: export that function and apply KEY=VALUE lines without overriding keys already present in the environment.',
    );
  }
  const loadsRepoEnv =
    /loadDotEnv\(\s*path\.join\([\s\S]*?['"]\.env['"]\s*\)/.test(envSource) ||
    /loadDotEnv\(\s*['"][^'"]*\.env['"]\s*\)/.test(envSource);
  if (!loadsRepoEnv) {
    problems.push(
      "server/env.mjs must call loadDotEnv on the repo-root .env file in the module body. Fix: call loadDotEnv(path.join(ROOT_DIR, '.env')) at top level so importing the module loads .env.",
    );
  }
  const first = firstImportSpecifier(indexSource);
  if (first !== './env.mjs') {
    problems.push(
      `server/index.mjs first import is '${first ?? ''}', so later modules can capture process.env before .env is loaded. Fix: put \`import './env.mjs';\` above every other import in server/index.mjs.`,
    );
  }
  return problems;
}

export function checkLaunchConfig(tree) {
  const files = tree?.files ?? {};
  const errors = [];
  for (const file of [...ROOT_FILES, 'server/index.mjs']) {
    if (typeof files[file] !== 'string') {
      errors.push(`${file} is missing. Fix: restore it so the launch port check has a source of truth.`);
    }
  }
  if (errors.length > 0) return errors;

  let pkg;
  try {
    pkg = JSON.parse(files['package.json']);
  } catch (error) {
    return [
      `package.json is not valid JSON (${error.message}). Fix: restore scripts.dev and scripts.preview so each has one --port flag.`,
    ];
  }

  const dev = scriptPort(pkg.scripts?.dev, 'package.json scripts.dev');
  const preview = scriptPort(pkg.scripts?.preview, 'package.json scripts.preview');
  if (dev.error) errors.push(dev.error);
  if (preview.error) errors.push(preview.error);
  if (dev.port != null && preview.port != null && dev.port !== preview.port) {
    errors.push(
      `package.json scripts.preview uses --port ${preview.port}, but scripts.dev uses --port ${dev.port}. Fix: set scripts.preview to --port ${dev.port}.`,
    );
  }

  const viteSource = files['vite.config.ts'];
  const vitePorts = [...viteSource.matchAll(/\bport:\s*(\d+)\b/g)].map((match) => Number(match[1]));
  const proxyPorts = [
    ...viteSource.matchAll(/target:\s*['"]https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/g),
  ].map((match) => Number(match[1]));
  if (dev.port != null) {
    if (vitePorts.length === 0) {
      errors.push(
        `vite.config.ts has no \`port:\` value. Fix: set \`port: ${dev.port}\` so it matches package.json scripts.dev.`,
      );
    } else if (vitePorts.some((port) => port !== dev.port)) {
      errors.push(
        `vite.config.ts sets port: ${vitePorts.join(', ')}, but package.json scripts.dev passes --port ${dev.port}. The CLI flag is the port Vite listens on. Fix: set vite.config.ts port to ${dev.port}.`,
      );
    }
  }

  const indexSource = files['server/index.mjs'];
  const listenDecl = indexSource.match(
    /const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Number\(\s*process\.env\.([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|\||\?\?)\s*(\d+)\s*\)/,
  );
  const listenUse = indexSource.match(/server\.listen\(\s*([A-Za-z_][A-Za-z0-9_]*)/);
  if (!listenDecl || !listenUse || listenDecl[1] !== listenUse[1]) {
    errors.push(
      'server/index.mjs does not bind its listen port with `const PORT = Number(process.env.<NAME> || <port>)` and `server.listen(PORT, ...)`. Fix: keep a single fallback of that form and pass the same binding to server.listen.',
    );
    return errors;
  }
  const apiEnvName = listenDecl[2];
  const apiPort = Number(listenDecl[3]);

  if (proxyPorts.length === 0) {
    errors.push(
      `vite.config.ts does not proxy /api to the API server. Fix: set the /api proxy target to http://127.0.0.1:${apiPort}.`,
    );
  }
  for (const proxyPort of proxyPorts) {
    if (proxyPort !== apiPort) {
      errors.push(
        `vite.config.ts proxies /api to ${proxyPort}, but server/index.mjs listens on ${apiPort} (process.env.${apiEnvName}). Fix: set the proxy target to http://127.0.0.1:${apiPort}.`,
      );
    }
  }

  const readme = files['README.md'];
  const webPort = dev.port;
  if (webPort != null) {
    const frontend = readme.match(/启动前端控制台（默认\s*(\d+)）/);
    if (!frontend) {
      errors.push(
        `README.md does not document the frontend port. Fix: write 启动前端控制台（默认 ${webPort}） in the quick start.`,
      );
    } else if (Number(frontend[1]) !== webPort) {
      errors.push(
        `README.md says the frontend default port is ${frontend[1]}, but package.json scripts.dev and vite.config.ts use ${webPort}. Fix: change "启动前端控制台（默认 ${frontend[1]}）" to "启动前端控制台（默认 ${webPort}）".`,
      );
    }
    const urls = [...readme.matchAll(/https?:\/\/127\.0\.0\.1:(\d+)\//g)];
    if (urls.length === 0) {
      errors.push(
        `README.md has no http://127.0.0.1:<port>/ console URL. Fix: document http://127.0.0.1:${webPort}/.`,
      );
    }
    for (const url of urls) {
      if (Number(url[1]) !== webPort) {
        errors.push(
          `README.md sends the browser to http://127.0.0.1:${url[1]}/, but the frontend listens on ${webPort}. Fix: change that URL to http://127.0.0.1:${webPort}/.`,
        );
      }
    }
  }
  const backend = readme.match(/启动引擎后端（默认\s*(\d+)）/);
  if (!backend) {
    errors.push(
      `README.md does not document the API port. Fix: write 启动引擎后端（默认 ${apiPort}） in the quick start.`,
    );
  } else if (Number(backend[1]) !== apiPort) {
    errors.push(
      `README.md says the API default port is ${backend[1]}, but server/index.mjs uses ${apiPort}. Fix: change "启动引擎后端（默认 ${backend[1]}）" to "启动引擎后端（默认 ${apiPort}）".`,
    );
  }

  const reads = collectEnvReads(files);
  const assignments = parseEnvAssignments(files['.env.example']);
  let pointedApiRename = false;
  for (const assignment of assignments) {
    if (reads.has(assignment.key)) continue;
    if (!assignment.commented && assignment.value === String(apiPort)) {
      errors.push(
        `.env.example assigns ${assignment.key}=${assignment.value}, but no server/*.mjs reads process.env.${assignment.key}. server/index.mjs reads process.env.${apiEnvName}. Fix: rename ${assignment.key} to ${apiEnvName} in .env.example.`,
      );
      pointedApiRename = true;
      continue;
    }
    const where = assignment.commented ? 'documents' : 'assigns';
    errors.push(
      `.env.example ${where} ${assignment.key}, but no server/*.mjs reads process.env.${assignment.key}. Fix: remove ${assignment.key} from .env.example, or read process.env.${assignment.key} in server/.`,
    );
  }
  const activeApi = assignments.find((assignment) => assignment.key === apiEnvName && !assignment.commented);
  if (!activeApi && !pointedApiRename) {
    errors.push(
      `.env.example does not set ${apiEnvName}. server/index.mjs uses process.env.${apiEnvName} || ${apiPort}. Fix: add an uncommented ${apiEnvName}=${apiPort} line.`,
    );
  } else if (activeApi && activeApi.value !== String(apiPort)) {
    errors.push(
      `.env.example sets ${apiEnvName}=${activeApi.value}, but server/index.mjs defaults to ${apiPort}. Fix: set ${apiEnvName}=${apiPort}.`,
    );
  }

  errors.push(...envLoaderProblems(indexSource, files['server/env.mjs']));
  return errors;
}

function report(errors) {
  if (errors.length === 0) {
    console.log('launch config: ok');
    return 0;
  }
  console.log(`launch config: ${errors.length} problem(s)`);
  console.log('');
  for (const error of errors) {
    console.log(error);
    console.log('');
  }
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const gitFlag = process.argv.indexOf('--git');
  if (gitFlag >= 0 && !process.argv[gitFlag + 1]) {
    console.log('Fix: pass a revision, for example node scripts/check-launch-config.mjs --git 0dbd8a9');
    process.exit(1);
  }
  const tree = gitFlag >= 0 ? loadGitTree(process.argv[gitFlag + 1]) : loadWorkingTree();
  process.exit(report(checkLaunchConfig(tree)));
}
