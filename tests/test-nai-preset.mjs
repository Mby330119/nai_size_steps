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

// 打印前端 closestPreset 的结果，格式与 test-nai-preset.py 一致，便于逐行比对。
// 做法：给 window/fetch 打桩，把真文件复制一份（只是多一行 export）再 import，
// 这样测的就是真代码，不是抄一遍的副本。
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const p = JS_PATH;
const tmp = SETUP_DIR_S + '/.tmp-nai-preset.mjs';

globalThis.window = {};
globalThis.fetch = () => Promise.resolve({ json: async () => ({}) });

writeFileSync(tmp, readFileSync(p, 'utf8') + '\nexport { closestPreset };\n', 'utf8');
const mod = await import(pathToFileURL(tmp).href);

const CASES = [[768, 768], [1920, 1080], [1080, 1920], [1500, 1000], [640, 960],
               [1200, 800], [900, 1600], [2048, 2048], [500, 500], [1024, 768]];
for (const tier of ['常规图', '大图']) {
  for (const [w, h] of CASES) {
    const [pw, ph] = mod.closestPreset(w, h, tier);
    console.log(`${tier === '常规图' ? '常规' : '大图'} ${w}x${h} -> ${pw}x${ph}`);
  }
}
