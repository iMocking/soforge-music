#!/usr/bin/env node
/**
 * 三端开发启动：Go API（cmd/api）+ Web（apps/web Vite）+ Console（apps/console Vite）。
 *
 * 不要写成 `npm run dev:web && go run ./cmd/api`：
 *  - dev:web 是常驻前台进程，`&&` 右侧永远轮不到；
 *  - `go run cmd/api/` 依赖模块路径写法与 cwd，统一写 `go run ./cmd/api`；
 *  - Windows 的 npm 脚本走 cmd.exe，`&` / `start /b` 不可移植，退出时也清不干净孙进程。
 *
 * 这里只用 Node 自带的 child_process：并行起三端、日志带 `[api]` / `[web]` / `[console]` 前缀，
 * 任一端退出或收到 Ctrl+C 时三端一起停（POSIX 杀进程组，Windows 用 taskkill /T），
 * 避免留下占端口的孤儿进程。不自动跑 docker compose，也不代跑 `-migrate`（那是对真库的 DDL）。
 *
 * 两个 Vite 工程都是 strictPort，端口被别的进程占掉时那一端会立刻退出、连带收摊其余两端——
 * 看到「console 已退出」先去查 9003 是不是被上一轮没清干净的 vite 占着（`netstat -ano | grep 9003`）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const GRACE_MS = 4_000;

function log(message) {
  process.stdout.write(`[dev:all] ${message}\n`);
}

/** 与 apps/web、apps/console 的 vite.config.ts 里那份 readPort 同规矩：config.local.yaml 覆盖 config.yaml，
 *  同一文件内按给定键名顺序取第一个命中的（console 的槽位正名是 adminport，旧名 consoleport 仍兼容）。 */
function readPort(keys) {
  const list = Array.isArray(keys) ? keys : [keys];
  for (const rel of ['config/config.local.yaml', 'config/config.yaml']) {
    const file = join(ROOT, rel);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const key of list) {
      const match = text.match(new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*(?:#.*)?$`, 'm'));
      if (match) return Number(match[1]);
    }
  }
  return null;
}

function prefixLines(stream, prefix, target) {
  let pending = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    pending += chunk;
    for (;;) {
      const idx = pending.indexOf('\n');
      if (idx === -1) break;
      const line = pending.slice(0, idx).replace(/\r$/, '');
      pending = pending.slice(idx + 1);
      target.write(`${prefix} ${line}\n`);
    }
  });
  stream.on('end', () => {
    if (pending) target.write(`${prefix} ${pending.replace(/\r$/, '')}\n`);
  });
}

const entries = [];
let stopping = false;
let finished = false;
let exitCode = 0;
let hardTimer = null;

function finish() {
  if (finished) return;
  finished = true;
  if (hardTimer) clearTimeout(hardTimer);
  process.exit(exitCode);
}

function signalEntry(entry, force) {
  if (entry.exited) return;
  if (IS_WIN) {
    /* npm.cmd 与 go run 都会再起子进程，只 kill 父进程会留下占端口的孙进程 */
    spawn('taskkill', ['/pid', String(entry.child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }
  const signal = force ? 'SIGKILL' : 'SIGTERM';
  try {
    process.kill(-entry.child.pid, signal); /* detached:true → 杀整个进程组 */
  } catch {
    try {
      entry.child.kill(signal);
    } catch {
      /* 已经退出 */
    }
  }
}

function onEntryExit(entry, code, signal) {
  if (entry.exited) return;
  entry.exited = true;
  if (stopping) {
    if (entries.every((e) => e.exited)) finish();
    return;
  }
  const how = signal ? `signal=${signal}` : `code=${code ?? 'null'}`;
  log(`${entry.name} 已退出（${how}），停止其余各端`);
  shutdown(1);
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  const alive = entries.filter((e) => !e.exited);
  if (alive.length === 0) return finish();
  for (const entry of alive) signalEntry(entry, false);
  hardTimer = setTimeout(() => {
    for (const entry of entries) if (!entry.exited) signalEntry(entry, true);
    setTimeout(finish, 500);
  }, GRACE_MS);
}

function launch({ name, command, args }) {
  const env = { ...process.env };
  if (process.stdout.isTTY && !env.FORCE_COLOR) env.FORCE_COLOR = '1';
  const child = spawn(command, args, {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WIN,
    windowsHide: true,
  });
  const entry = { name, child, exited: false };
  entries.push(entry);
  if (child.stdout) prefixLines(child.stdout, `[${name}]`, process.stdout);
  if (child.stderr) prefixLines(child.stderr, `[${name}]`, process.stderr);
  child.once('error', (err) => {
    log(`${name} 启动失败：${err.message}`);
    onEntryExit(entry, 1, null);
  });
  /* close 在 stdio 排空后触发，比 exit 少丢最后几行日志 */
  child.once('close', (code, signal) => onEntryExit(entry, code, signal));
}

function launchNpmScript(name, script) {
  if (IS_WIN) {
    /* Windows 上 .cmd 不能直接 execFile，经 cmd.exe 起；不用 shell:true 以免 DEP0190 警告 */
    const comspec = process.env.ComSpec || 'cmd.exe';
    launch({ name, command: comspec, args: ['/d', '/s', '/c', `npm run ${script}`] });
    return;
  }
  launch({ name, command: 'npm', args: ['run', script] });
}

if (!existsSync(join(ROOT, 'cmd/api/main.go'))) {
  log('找不到 cmd/api/main.go，请在仓库根运行');
  process.exit(1);
}
if (!existsSync(join(ROOT, 'apps/web/package.json'))) {
  log('找不到 apps/web/package.json，请在仓库根运行');
  process.exit(1);
}
if (!existsSync(join(ROOT, 'apps/console/package.json'))) {
  log('找不到 apps/console/package.json，请在仓库根运行');
  process.exit(1);
}

const apiPort = readPort('apiport');
const webPort = readPort('webport');
const consolePort = readPort(['consoleport', 'adminport']);

log('并行启动 API、Web 与 Console（Ctrl+C 一起退出）');
if (apiPort) log(`API      http://127.0.0.1:${apiPort}  ← go run ./cmd/api`);
if (webPort) log(`Web      http://localhost:${webPort}  ← npm run dev:web`);
if (consolePort) log(`Console  http://localhost:${consolePort}  ← npm run dev:console（包名 soforge-console，不是 @soforge/admin）`);
log('PG/Redis/RustFS 需先 docker compose up -d；首次建表手动跑 go run ./cmd/api -migrate');

for (const sig of IS_WIN ? ['SIGINT', 'SIGTERM', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  try {
    process.on(sig, () => {
      if (!stopping) log(`收到 ${sig}，正在关闭三端…`);
      shutdown(0);
    });
  } catch {
    /* 个别平台不支持某个信号时跳过 */
  }
}

launch({ name: 'api', command: 'go', args: ['run', './cmd/api'] });
launchNpmScript('web', 'dev:web');
launchNpmScript('console', 'dev:console');
