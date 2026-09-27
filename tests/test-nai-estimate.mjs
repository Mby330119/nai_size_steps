// 路径自动探测：这段代码自己找插件目录，不写死任何人的电脑路径
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));   // …/nai_size_steps/tests
const PLUGIN_DIR = path.dirname(TESTS_DIR);                       // …/nai_size_steps
const CUSTOM_NODES = path.dirname(PLUGIN_DIR);                    // …/custom_nodes
const COMFY_ROOT = path.dirname(CUSTOM_NODES);                    // …/ComfyUI
const JS_PATH = path.join(PLUGIN_DIR, 'web', 'js', 'nai_quick.js');
const SETUP_DIR = path.join(TESTS_DIR, '_tmp');
fs.mkdirSync(SETUP_DIR, { recursive: true });
const SETUP_DIR_S = SETUP_DIR;

// 前端面板的 Anlas 预估公式是否与后端 anlas.py 一致（直接跑 nai_quick.js 里的真函数）
import { readFileSync } from 'node:fs';

const p = JS_PATH;
// 第一行是 const app = window.comfyAPI...（没有 window 的 node 里跑不了）→ 换成空壳
let src = readFileSync(p, 'utf8')
  .replace(/^const app = window\.comfyAPI[\s\S]*?;$/m, 'const app = { registerExtension() {} };');
src += '\nexport { estimate, closestPreset, SIZE_PRESETS };\n';
const mod = await import('data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64'));

// 期望值来自 test-nai-quick.py 跑 anlas.py 的结果
const cases = [
  ['832x1216 @28 随机', 832, 1216, 28, 1.0, { plain: 20, opus: 0 }],
  ['1024x1536 @28 随机', 1024, 1536, 28, 1.0, { plain: 30, opus: 30 }],
  ['1088x1920 @28 随机', 1088, 1920, 28, 1.0, { plain: 40, opus: 40 }],
  ['832x1216 @28 图生图0.7', 832, 1216, 28, 0.7, { plain: 14, opus: 0 }],
  ['832x1216 @40 随机', 832, 1216, 40, 1.0, { plain: 27, opus: 27 }],
  ['1024x1024 @28 随机', 1024, 1024, 28, 1.0, { plain: 20, opus: 0 }],
];

let bad = 0;
for (const [name, w, h, steps, strength, exp] of cases) {
  const a = mod.estimate(w, h, steps, 1, strength, false);
  const b = mod.estimate(w, h, steps, 1, strength, true);
  const ok = a.total === exp.plain && b.total === exp.opus;
  if (!ok) bad++;
  console.log(`${ok ? '[OK]' : '[XX]'} ${name}: 非Opus ${a.total}(期望 ${exp.plain}) / Opus ${b.total}(期望 ${exp.opus})${b.free ? ' 首张免费' : ''}`);
}

// 参考图比例 → 最近档位（与后端 _closest_preset 相同规则，另见 test-nai-preset.*）
// 期望值按**当前**的档位表算：常规图 = 832×1216 / 1216×832 / 1024×1024；大图 = 1024×1536 / 1536×1024 / 1472×1472
// 调档位的比例（宽/高）分别落在哪个档上：
//   >2.14 → 横图；1.33~2.14 → 方图；0.75~1.33 → 竖图；<0.75 也只能落到竖图
const presets = [
  [768, 768, '常规图', 1024, 1024],      // 1.00 → 方图
  [1920, 1080, '常规图', 1216, 832],     // 1.78 → 横图
  [1080, 1920, '常规图', 832, 1216],     // 0.56 → 竖图
  [1500, 1000, '常规图', 1216, 832],     // 1.50 → 横图（比例离 1.46 最近）
  [640, 960, '常规图', 832, 1216],       // 0.67 → 竖图
  [1200, 800, '常规图', 1216, 832],      // 1.50 → 横图
  [768, 768, '大图', 1472, 1472],
  [1920, 1080, '大图', 1536, 1024],
  [1080, 1920, '大图', 1024, 1536],
  [1500, 1000, '大图', 1536, 1024],
];
for (const [w, h, tier, ew, eh] of presets) {
  const got = mod.closestPreset(w, h, tier);
  const ok = got[0] === ew && got[1] === eh;
  if (!ok) bad++;
  console.log(`${ok ? '[OK]' : '[XX]'} ${tier} ${w}x${h} → ${got[0]}x${got[1]}（期望 ${ew}x${eh}）`);
}

console.log(bad === 0 ? '\n全部一致' : `\n${bad} 项不一致`);
process.exit(bad === 0 ? 0 : 1);
