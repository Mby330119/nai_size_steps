// 一把跑完所有测试：node tests/run-all.mjs [node|python|all]
//
// 路径全部自动探测（从本文件位置往上找），不写死任何人的电脑路径 —— clone 下来就能跑。
//
// 实现上的一个讲究：不用管道抓子进程输出（stdio: 'pipe'）。
// 某些受限环境（以及 Node 的某些平台组合）下拿不到管道会直接 EPERM，
// 于是整个汇总脚本全红 —— 那是脚本的毛病，不是测试的毛病。
// 这里改成：子进程输出直接写进一个日志文件，写完了再读回来做摘要。两种环境都稳。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.dirname(TESTS_DIR);
const LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'naiq-tests-'));

const which = process.argv[2] ?? 'all';
// 只收测试文件；把自己排除掉（不然会递归跑自己）
const list = (ext) => fs.readdirSync(TESTS_DIR)
  .filter((f) => f.endsWith(ext) && f !== path.basename(fileURLToPath(import.meta.url)))
  .sort();

// Python 解释器：先在 ComfyUI 目录附近找便携版，再退回 PATH
function findPython() {
  const cands = [];
  let dir = PLUGIN_DIR;
  for (let i = 0; i < 4; i++) {
    dir = path.dirname(dir);
    cands.push(path.join(dir, 'python_embeded', 'python.exe'));
    cands.push(path.join(dir, 'python_embeded', 'bin', 'python3'));
    cands.push(path.join(dir, 'python_embed', 'python.exe'));
  }
  cands.push('python3', 'python');
  for (const c of cands) {
    if (c.includes(path.sep) && !fs.existsSync(c)) continue;
    const probe = spawnSync(c, ['-c', 'print(1)'], { stdio: 'ignore' });
    if (probe.status === 0) return c;
  }
  return null;
}

// 跑一个测试：输出写文件，返回 { ok, tail }
function runOne(label, cmd, args, env) {
  const logFile = path.join(LOG_DIR, `${label.replace(/[^\w.-]/g, '_')}.log`);
  const fd = fs.openSync(logFile, 'w');
  let status = null;
  try {
    const r = spawnSync(cmd, args, { cwd: PLUGIN_DIR, env: env ?? process.env, stdio: ['ignore', fd, fd] });
    status = r.status;
    if (r.error) fs.writeSync(fd, `\n[启动失败] ${r.error.code ?? r.error.message}\n`);
  } finally {
    fs.closeSync(fd);
  }
  const text = fs.readFileSync(logFile, 'utf8');
  const lines = text.trim().split('\n').filter(Boolean);
  const tail = lines.slice(-1)[0] ?? '(无输出)';
  const marks = lines.filter((l) => l.startsWith('[XX]')).length;
  if (marks) fs.appendFileSync(logFile, '');
  return { ok: status === 0, tail: tail.slice(0, 100), marks, logFile };
}

const results = [];
function report(label, r) {
  results.push({ label, ...r });
  console.log(`[${r.ok ? 'OK  ' : 'FAIL'}] ${label.padEnd(30)} ${r.tail}`);
}

console.log(`插件目录：${PLUGIN_DIR}`);
console.log(`运行日志：${LOG_DIR}\n`);

if (which === 'all' || which === 'node') {
  console.log('=== Node 测试（前端逻辑，离线打桩） ===');
  for (const f of list('.mjs')) {
    report(f, runOne(f, process.execPath, [path.join(TESTS_DIR, f)]));
  }
}
if (which === 'all' || which === 'python') {
  console.log('\n=== Python 测试（需要 ComfyUI 的 Python 环境） ===');
  const py = findPython();
  if (!py) {
    console.log('[跳过] 没找到可用的 Python 解释器（装了 ComfyUI 的话正常都会有）');
  } else {
    console.log(`用：${py}\n`);
    const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
    for (const f of list('.py')) {
      report(f, runOne(f, py, [path.join(TESTS_DIR, f)], env));
    }
  }
}

const ok = results.filter((r) => r.ok).length;
console.log(`\n通过 ${ok}/${results.length}`);
const bad = results.filter((r) => !r.ok);
if (bad.length) {
  console.log('\n没过的：');
  for (const b of bad) console.log(`  · ${b.label}  →  ${b.tail}`);
  console.log('\n注意：有几个测试依赖本机环境，不是代码问题 ——');
  console.log('  · test-nai-quick.py        需要 ComfyUI 正在运行（要服务器实例）');
  console.log('  · test-chatag-characters.py 需要 output/NAI 下有历史出图');
  console.log('  · test-插件编码安全.py      需要有能输出 UTF-8 的控制台（设 PYTHONIOENCODING=utf-8）');
  console.log('完整输出在：' + LOG_DIR);
}
process.exit(bad.length ? 1 : 0);
