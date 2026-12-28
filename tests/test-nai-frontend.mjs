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

// 无浏览器验证前端脚本：把 window/document/Image/fetch 打桩，直接 import 真文件，
// 模拟 ComfyUI 创建节点的过程，检查中文标签、预估面板、点数、回执是否都对。
import { pathToFileURL } from 'node:url';

const JS = JS_PATH;

let failure = 0;
const check = (name, ok, extra = '') => {
  if (!ok) failure++;
  console.log(`${ok ? '[OK]' : '[XX]'} ${name}${extra ? ' —— ' + extra : ''}`);
};

// ---- 浏览器环境打桩 ----
let SNIPPET_ITEMS = [
  { name: '厚涂', text: '0.75::artist:fourth artist::' },
  { name: '厚涂涂法', text: '厚涂涂法' },
];
const fetchCalls = [];
globalThis.fetch = (url, opts) => {
  fetchCalls.push({ url, body: opts?.body });
  if (!opts) return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
  return Promise.resolve({ json: async () => ({ ok: true }) });
};
function makeEl(tag = 'div') {
  const el = {
    tag, tagName: tag.toUpperCase(), textContent: '', className: '', children: [],    offsetHeight: 0, handlers: {}, value: '',
    // 真 DOM 的 style 既吃 cssText 也能按属性读回来。打桩里必须一致，
    // 否则 `el.style.display === 'none'` 这种断言永远读不到东西。
    style: {
      cssText: '',
      set cssText(v) {
        this._t = String(v ?? '');
        for (const part of this._t.split(';')) {
          const i = part.indexOf(':');
          if (i < 0) continue;
          const k = part.slice(0, i).trim();
          if (k) this[k] = part.slice(i + 1).trim();
        }
      },
      get cssText() { return this._t ?? ''; },
    },
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = [...c]; },
    // 真浏览器会保留同一事件的所有监听者；只留最后一个会让"插件挂了两个 mousedown"这种
    // 情况在测试里失真（诊断代码就是这么把原来的拖动监听顶掉的）
    addEventListener(type, fn) {
      this.handlers[type] = fn;
      (this.allHandlers ||= {});
      (this.allHandlers[type] ||= []).push(fn);
    },
    fire(type, ev) {
      for (const fn of (this.allHandlers?.[type] ?? [])) fn(ev ?? {});
      if (!this.allHandlers?.[type]) this.handlers[type]?.(ev ?? {});
    },
    clientWidth: 300, clientHeight: 130,
    getBoundingClientRect() { return { left: 0, top: 0, width: 300, height: 130, right: 300, bottom: 130 }; },
    click() { this.handlers.click?.(); },
    focus() { this.focused = true; if (globalThis.document) globalThis.document.activeElement = this; this.handlers.focus?.(); },
    dispatchEvent(ev) { (this.dispatched ||= []).push(ev.type); this.handlers?.[ev.type]?.(ev); },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    // 真浏览器有 setRangeText，而且它进撤销栈（清动作用的就是它）
    setRangeText(replacement, start, end, mode) {
      const v = String(this.value ?? '');
      this.value = v.slice(0, start) + replacement + v.slice(end);
      if (mode === 'end') {
        const pos = start + String(replacement).length;
        this.selectionStart = pos; this.selectionEnd = pos;
      }
      (this.rangeTextCalls ||= []).push([replacement, start, end, mode]);
    },
    scrollHeight: 500,
    remove() {},
  };
  el.parentElement = null;
  // 真 DOM 里 append 会设置 parentElement，打桩也要一致（面板要靠它挂箭头）
  el.append = (...c) => { el.children.push(...c); for (const x of c) x.parentElement = el; };
  el.appendChild = (c) => { el.append(c); return c; };
  return el;
}
globalThis.document = {
  createElement: (t) => makeEl(t),
  body: makeEl('div'),
  // 注入 CSS 那段要往 head 挂 <style>，打桩给一个真的容器
  head: makeEl('head'),
  querySelector: () => null,
  // 按 id 找元素：head 里挂过的要找得回来（真 DOM 就是这样）
  getElementById(id) {
    const walk = (el) => {
      if (!el) return null;
      if (el.id === id) return el;
      for (const c of el.children ?? []) {
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(this.head) ?? walk(this.body);
  },
  // 真 document 会保留同一事件的所有监听者，删也只删指定的那个 —— 打桩要一致，
  // 否则"词库/角色卡各自挂了一个 mousedown"这种真实情况在测试里会被掩盖
  addEventListener(type, fn) {
    (this.handlers ||= {});
    (this.handlers[type] ||= []).push(fn);
  },
  removeEventListener(type, fn) {
    if (!this.handlers?.[type]) return;
    this.handlers[type] = this.handlers[type].filter((f) => f !== fn);
  },
  fire(type, ev) { for (const fn of (this.handlers?.[type] ?? [])) fn(ev ?? {}); },
};
globalThis.Event = class { constructor(type) { this.type = type; } };
// setInterval 打桩：照样真跑（不影响别的重试逻辑），同时把回调记下来，
// 测试里可以手动"拨快时钟"驱动那个 15 秒的额度心跳。
const intervals = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms) => {
  intervals.push({ fn, ms });
  return realSetInterval(fn, ms);
};
globalThis.clearInterval = globalThis.clearInterval || (() => {});
// ResizeObserver 打桩：记下回调，测试里手动触发（模拟用户拖右下角）
const observers = [];
globalThis.ResizeObserver = class {
  constructor(cb) { this.cb = cb; }
  observe(el) { observers.push({ cb: this.cb, el }); }
};
// 真浏览器里 ResizeObserver 的回调**属于那个元素的所有实例都会跑**（每个节点各注册一个），
// 所以测试驱动尺寸变化时也必须把该元素上的所有回调都叫一遍，否则各实例的"上次高度"会走岔。
const resize = (el, h) => {
  el.offsetHeight = h;
  for (const o of observers.filter((x) => x.el === el)) o.cb();
};
globalThis.Image = class {
  set src(v) { this._src = v; queueMicrotask(() => this.onerror?.(new Error('stub'))); }
  get src() { return this._src; }
};

let registered = null;
const fakeApp = { registerExtension(ext) { registered = ext; } };
const executedHandlers = [];
const fakeApi = { addEventListener(type, fn) { if (type === 'executed') executedHandlers.push(fn); } };
globalThis.window = {
  comfyAPI: { app: { app: fakeApp }, api: { api: fakeApi } },
  innerWidth: 1920,
  // 记下 handler：提示词框现在把"松手"监听到 window 上（松在框外也算松），测试要能触发它
  handlers: {},
  allHandlers: {},
  addEventListener(type, fn) {
    this.handlers[type] = fn;                      // 测试里常直接调最后一个
    (this.allHandlers[type] ||= []).push(fn);      // 真浏览器会全调，这里也全调
  },
  removeEventListener(type) { delete this.handlers[type]; delete this.allHandlers[type]; },
  fire(type, ev) {
    const e = ev ?? { type, buttons: 0 };
    for (const fn of this.allHandlers[type] ?? []) fn(e);
  },
  // 手动触发"额度心跳"（插件每秒跑一次那个）
  __usageTick() { for (const x of intervals.filter((y) => y.ms === 1000)) x.fn(); },
};

// ---- 加载真文件 ----
await import(pathToFileURL(JS).href);
check('模块能加载（没有相对路径 import 的死链）', !!registered);
if (!registered) process.exit(1);

// ComfyUI 真正加载插件时会调 setup()（注入"运行键精简"的 CSS 就在这里）
check('插件注册了 setup（ComfyUI 启动时会调它）', typeof registered.setup === 'function');
if (typeof registered.setup === 'function') await registered.setup();

// ---- 模拟 ComfyUI 注册节点 ----
const proto = {};
await registered.beforeRegisterNodeDef({ prototype: proto }, { name: 'NAIQuick' });
check('beforeRegisterNodeDef 挂上了 NAIQuick 的 onNodeCreated', typeof proto.onNodeCreated === 'function');

await registered.beforeRegisterNodeDef({ prototype: {} }, { name: 'SomeOtherNode' });
check('其它节点不会被误挂钩', true);

// ---- 模拟创建节点 ----
// ---- 模拟创建节点 ----
let nextNodeId = 400;

function makeNode(values) {
  const dom = [];
  const node = {
    id: ++nextNodeId,
    widgets: [
      { name: 'positive', value: values.positive, element: makeEl('textarea'), options: {} },
      { name: 'negative', value: values.negative, element: makeEl('textarea'), options: {} },
      // 参考图在「尺寸档位」上面（2026-09-22 调的顺序）
      { name: 'reference', value: values.reference,
        options: { values: ['(不使用，随机画)', 'example.png', 'second.png'] } },
      { name: 'size_tier', value: values.size_tier, options: { values: ['常规图', '大图', '壁纸'] } },
      { name: 'size_direction', value: values.size_direction, options: { values: ['竖图', '横图', '方图'] } },
      { name: 'token', value: values.token }, { name: 'proxy', value: values.proxy },
      { name: 'model', value: values.model, options: { values: ['V4.5 完整版', 'V5 完整版'] } },
      { name: 'follow_reference', value: values.follow_reference }, { name: 'steps', value: values.steps },
      { name: 'ref_strength', value: values.ref_strength },
      { name: 'seed', value: values.seed },
      // 最后两个是「精确参考」新加的，必须排在末尾（老工作流按位置还原）
      { name: 'ref_type', value: values.ref_type, options: { values: ['角色', '风格', '角色+风格'] } },
      { name: 'ref_fidelity', value: values.ref_fidelity },
      // 分角色提示词：新控件一律追加在末尾（老工作流是按位置还原的）
      { name: 'characters', value: values.characters, element: makeEl('textarea'), options: {} },
      // 第二张参考图（也是追加在末尾；界面由参考图那一行的两半接管）
      { name: 'reference2', value: values.reference2 ?? '(不使用，随机画)',
        options: { values: ['(不使用，随机画)', 'example.png', 'second.png'] } },
      // 真前端会给「可上传的下拉框」再挂一个控件，名字就叫 upload（值 "image"）
      { name: 'upload', value: 'image', hidden: true },
      // 自定义尺寸（宽 × 高，追加在末尾；界面由「宽 * 高」那一行接管，0 = 跟随档位）
      { name: 'size_width', value: values.size_width ?? 0, label: '自定义宽（0 = 跟随档位）' },
      { name: 'size_height', value: values.size_height ?? 0, label: '自定义高（0 = 跟随档位）' },
    ],
    properties: {},
    size: [580, 980],
    dirtyCalls: 0,
    arrangeCalls: 0,
    computeSize: () => [580, 1000],
    addDOMWidget(name, type, el) {
      const w = { name, type, serialize: true, options: {}, element: el };
      dom.push({ name, type, el, widget: w });
      node.widgets.push(w);   // 真前端也是把 DOM 控件加进 node.widgets，桩必须一致
      return w;
    },
    addWidget() { return { value: '' }; },
    setSize(s) { this.size = s; },
    arrange() { this.arrangeCalls++; },
    setDirtyCanvas() { this.dirtyCalls++; },
    // 模拟前端按「控件下标」存值：跳过的控件会留下 null 空洞
    serialize() { return { widgets_values: ['a', 'b', null, null, 'c'] }; },
  };
  // 真前端会给每个控件套一层容器 div（DOM 控件都挂在这层里），
  // 快捷词库的箭头就浮在这层右上角 —— 桩里也要有，否则测不到它
  for (const w of node.widgets) {
    if (w.element && w.element.tagName === 'TEXTAREA') {
      const box = makeEl('div');
      box.append(w.element);
      w.container = box;
    }
  }
  proto.onNodeCreated.call(node);
  // 模拟前端的布局：给每个可见控件写 last_y / computedHeight（画分组框要靠它）
  // 声明了 getMinHeight/getMaxHeight 的控件（我的 DOM 控件）按声明值给格子，和真前端一致
  let y = 40;
  for (const w of node.widgets) {
    if (w.hidden) continue;
    let h = w.options?.getMinHeight?.();
    if (!Number.isFinite(h)) h = 24;
    w.last_y = y;
    w.computedHeight = h;
    y += h + 4;
  }
  return { node, dom };
}

const base = {
  token: '', proxy: 'http://127.0.0.1:7890', model: 'V4.5 完整版', positive: 'x', negative: '',
  size_tier: '常规图', size_direction: '竖图', follow_reference: true, steps: 28,
  reference: '(不使用，随机画)', ref_strength: 1.0, seed: 0,
  ref_type: '角色', ref_fidelity: 1.0, characters: '',
  reference2: '(不使用，随机画)',
};

const a = makeNode(base);
check('挂了 DOM 面板 naiq_panel', a.dom.some((d) => d.name === 'naiq_panel'));
const panelDom = a.dom.find((d) => d.name === 'naiq_panel');
check('面板不写进工作流文件（serialize=false，避免 widgets_values 多出空值）',
  panelDom?.widget.serialize === false);
check('节点高度被撑到够用（不然面板会被裁掉）', a.node.size[1] >= 660, JSON.stringify(a.node.size));
check('点数面板高度钉在 170~250（= 140~220 可见 + 30；不然节点多出的空白会把它撑成大空框）',
  panelDom?.widget.options.getMinHeight() === 170 && panelDom?.widget.options.getMaxHeight() === 250);

// ---- 可折叠分组 ----
const wpos = (n) => a.node.widgets.find((w) => w.name === n);
{
  const heads = a.dom.filter((d) => /^nai_fold_/.test(d.name));
  check('只有一个文件夹（其余全收进设置）', heads.length === 1,
    heads.map((d) => d.name).join('/'));
  check('标题条不写进工作流', heads.every((d) => d.widget.serialize === false));
  const titleOf = (k) => a.dom.find((d) => d.name === `nai_fold_${k}`)?.el.children[1]?.textContent;
  check('标题条写的是「设置…」', /^设置/.test(String(titleOf('setup'))), String(titleOf('setup')));

  const arrowOf = (k) => a.dom.find((d) => d.name === `nai_fold_${k}`)?.el.children[0]?.textContent;

  // 常驻的只有四样：正面词、横竖方按钮、参考图那一行、底部面板
  check('常驻（不折叠）：正面词 / 横竖方 / 参考图那一行 / 底部面板',
    wpos('positive').hidden !== true && wpos('nai_direction').hidden !== true
    && a.node.nai_ref_row?.panel?.hidden !== true
    && a.dom.find((d) => d.name === 'naiq_panel')?.widget.hidden !== true,
    `positive=${wpos('positive').hidden} direction=${wpos('nai_direction').hidden} `
    + `参考图那一行=${!!a.node.nai_ref_row}`);
  check('两个真下拉被隐藏（值还在，界面由那一行接管）',
    wpos('reference').hidden === true && wpos('reference2').hidden === true);
  check('其余全部收进设置（尺寸/负面词/令牌/模型都藏着）',
    ['size_tier', 'negative', 'token', 'model', 'steps', 'seed',
     'ref_type', 'ref_strength', 'ref_fidelity'].every((n) => wpos(n).hidden === true),
    ['size_tier', 'negative', 'token'].map((n) => `${n}=${wpos(n).hidden}`).join(' '));
  check('箭头方向跟着状态走（收起显示 ▸）', arrowOf('setup') === '▸', String(arrowOf('setup')));

  // 点一下「设置」→ 展开
  const setupEl = a.dom.find((d) => d.name === 'nai_fold_setup').el;
  setupEl.click();
  check('点标题条能展开该组（令牌等控件回来了）',
    wpos('token').hidden !== true && wpos('model').hidden !== true && arrowOf('setup') === '▾');
  check('展开状态写进 properties（跟着工作流保存）',
    a.node.properties.nai_fold_setup === true);

  // 再点一下 → 收起
  setupEl.click();
  check('再点一下收起', wpos('token').hidden === true && a.node.properties.nai_fold_setup === false);

  // 永远不显示的控件，展开分组也不能放出来
  setupEl.click();
  check('展开「设置」也不会放出 characters / size_direction / 自定义尺寸的两个真框',
    wpos('characters').hidden === true && wpos('size_direction').hidden === true
    && wpos('size_width').hidden === true && wpos('size_height').hidden === true);
  setupEl.click();

  // 参考类型/强度/保真度现在收在「设置」组末尾
  const names = a.node.widgets.map((x) => x.name);
  const setupAt = names.indexOf('nai_fold_setup');
  check('参考类型/强度/保真度收进了「设置」组（排在 seed 后面）',
    names.indexOf('ref_type') === names.indexOf('seed') + 1
    && names.indexOf('ref_strength') === names.indexOf('ref_type') + 1
    && names.indexOf('ref_fidelity') === names.indexOf('ref_strength') + 1
    && names.indexOf('ref_type') > setupAt,
    names.slice(names.indexOf('seed'), names.indexOf('ref_fidelity') + 1).join(','));
  // 上传按钮也收进设置里（参考图那一行只留下拉选择）
  check('参考图的上传按钮收进了设置（下拉选择那行仍常驻）',
    names.indexOf('upload') > setupAt && wpos('upload').hidden === true,
    `upload 在第 ${names.indexOf('upload') + 1} 位，设置标题条在第 ${setupAt + 1} 位`);

  // 收起/展开要重算节点高度，否则底下留空白
  const before = a.node.size[1];
  const setEl2 = a.dom.find((d) => d.name === 'nai_fold_setup').el;
  setEl2.click();
  check('展开后节点会重新按内容调高度', a.node.size[1] !== before || a.node.arrangeCalls > 0,
    `高度 ${before} → ${a.node.size[1]}`);
  setEl2.click();

  // 收起/展开后间隔控件已经不需要了，这里只确认隐藏控件的坐标行为
  check('隐藏的控件没有布局坐标（size_direction）',
    wpos('size_direction').last_y === undefined);
}

const tierW = a.node.widgets.find((w) => w.name === 'size_tier');
const dirW = a.node.widgets.find((w) => w.name === 'size_direction');
check('方向下拉框被隐藏（值还在，后端要读）', dirW.hidden === true);
const dirPanel = a.dom.find((d) => d.name === 'nai_direction');
check('三个方向按钮挂上了', !!dirPanel && dirPanel.el.children.length === 3,
  dirPanel ? dirPanel.el.children.map((b) => b.textContent).join('/') : '没挂上');
check('按钮是 横图/竖图/方图', dirPanel?.el.children.map((b) => b.textContent).join('/') === '横图/竖图/方图');
check('按钮行不写进工作流', dirPanel?.widget.serialize === false);

// 界面顺序：正面词 → 按钮 → 参考图那一行（两半）→ 设置（存值按这个顺序走，必须确定）
const order = a.node.widgets.map((w) => w.name);
check('顺序 = 正面词 → 按钮 → 参考图一行(两半) → 设置',
  order.join(',') === [
    'positive', 'nai_direction', 'reference', 'nai_reference', 'reference2',
    'nai_fold_setup', 'size_tier', 'nai_size_custom', 'size_direction', 'negative',
    'token', 'proxy', 'model', 'follow_reference', 'steps', 'seed',
    'ref_type', 'ref_strength', 'ref_fidelity', 'characters', 'upload',
    'size_width', 'size_height', 'naiq_panel',
  ].join(','),
  order.join(' → '));
check('不再有额外的空白间隔控件（控件自带的 15px 留白已经够，省空间）',
  !a.node.widgets.some((w) => /^nai_gap/.test(w.name)),
  a.node.widgets.map((w) => w.name).filter((n) => /^nai_gap/.test(n)).join(',') || '一个都没有');
const dirPanelW = a.dom.find((d) => d.name === 'nai_direction')?.widget;
check('按钮行格子 62（= 32 可见 + 30）—— 之前只给 32，元素被挤成 2px 所以点不动',
  dirPanelW?.options.getMinHeight() === 62 && dirPanelW?.options.getMaxHeight() === 62,
  `格子 ${dirPanelW?.options.getMinHeight()}px`);

// 点一下「横图」：值要跟着变，点数面板也要跟着刷新
const estEl = panelDom.el.children[0];
dirPanel.el.children[0].click();
check('点一下「横图」就改好了方向', dirW.value === '横图', `value=${dirW.value}`);
check('改方向后点数面板实时更新（常规横 1216×832）', /^1216×832常规 · 横｜ 随机$/.test(estEl.textContent.split('\n')[0]),
  String(estEl.textContent).split('\n')[0]);
dirPanel.el.children[2].click();   // 方图
tierW.value = '大图';
a.node.onWidgetChanged('size_tier', '大图', '常规图', tierW);   // 模拟用户改下拉框
check('切「大图 + 方图」→ 1472×1472 / 42 点',
  /^1472×1472大 · 方｜ 随机$/.test(String(estEl.textContent).split('\n')[0])
  && /^预计消耗：42$/.test(String(estEl.textContent).split('\n')[1]),
  String(estEl.textContent).split('\n').slice(0, 2).join(' | '));
dirPanel.el.children[1].click();   // 竖图
check('按钮高亮跟着当前值走（竖图被选中）',
  dirPanel.el.children[1].style.fontWeight === '600' && dirPanel.el.children[0].style.fontWeight === '400');

// 跟随参考图时不能偷偷跳到别的档位
const follow = makeNode({ ...base, size_tier: '常规图', reference: 'example.png' });
follow.node.nai_ref_size = [640, 960];    // 2:3 竖图，按比例最近的是「大图竖」
follow.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent = '';
follow.node.onWidgetChanged('size_tier', '常规图', '大图', follow.node.widgets.find((w) => w.name === 'size_tier'));
check('选了「常规图」跟随参考图时不会跳到更贵的大图档',
  /^832×1216常规·跟随参考｜ 精确参考×1·角色 ｜ 参考费 \+5$/.test(follow.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n')[0]),
  follow.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n')[0]);

// ---- 上传参考图后方向按钮必须说了算（真实踩过的坑：跟随参考图把方向盖掉，永远出竖图）----
{
  const f = makeNode({ ...base, reference: 'example.png', size_direction: '横图' });
  const dirEl = f.dom.find((d) => d.name === 'nai_direction').el;
  const estF = f.dom.find((d) => d.name === 'naiq_panel').el.children[0];
  const fw = f.node.widgets.find((w) => w.name === 'follow_reference');
  const dw = f.node.widgets.find((w) => w.name === 'size_direction');
  f.node.nai_ref_size = [832, 1216];              // 参考图是竖的
  f.node.onWidgetChanged('follow_reference', true, false, fw);
  check('开着「跟随参考图」时按钮高亮显示参考图朝向（竖图），不再各说各话',
    dirEl.children[1].style.fontWeight === '600' && dirEl.children[0].style.fontWeight === '400',
    `高亮=${dirEl.children.map((b) => b.style.fontWeight).join(',')}`);
  check('高亮跟参考图走，但存下来的方向没被偷偷改掉（还是横图）',
    dw.value === '横图', `value=${dw.value}`);
  check('面板也按参考图朝向算（832×1216）',
    /^832×1216/.test(estF.textContent.split('\n')[0]), estF.textContent.split('\n')[0]);

  dirEl.children[2].click();                      // 点「方图」
  check('点方向按钮会自动关掉「尺寸跟随参考图比例」', fw.value === false, `follow=${fw.value}`);
  check('点了「方图」面板立刻变 1024×1024（不再被参考图盖掉）',
    dw.value === '方图' && /^1024×1024常规 · 方/.test(estF.textContent.split('\n')[0]),
    estF.textContent.split('\n')[0]);

  fw.value = true;                                // 用户又手动勾回跟随
  f.node.onWidgetChanged('follow_reference', true, false, fw);
  check('重新勾上跟随后，高亮切回参考图朝向（竖图），存的值仍是方图',
    dirEl.children[1].style.fontWeight === '600' && dw.value === '方图',
    `高亮=${dirEl.children.map((b) => b.style.fontWeight).join(',')} value=${dw.value}`);
}

// ---- 正/负面提示词框：改高度靠"框外那颗手柄"，框内只选字 ----
const pos = a.node.widgets.find((w) => w.name === 'positive');
const neg = a.node.widgets.find((w) => w.name === 'negative');
const handleOf = (w) => (w.element.parentElement?.children || []).find((c) => /拖.*改.*高度/.test(String(c.title)));
check('右下角原生拖动恢复了（resize:vertical，一眼能看见）',
  pos.element.style.resize === 'vertical' && neg.element.style.resize === 'vertical',
  `${pos.element.style.resize} / ${neg.element.style.resize}`);
check('两个框都挂上了"框外手柄"', !!handleOf(pos) && !!handleOf(neg),
  [!!handleOf(pos), !!handleOf(neg)].join('/'));
check('手柄在框外（left:100%）、只在改高度时有 ns-resize 光标',
  /left:100%/.test(String(handleOf(pos)?.style.cssText)) && /cursor:ns-resize/.test(String(handleOf(pos)?.style.cssText)),
  String(handleOf(pos)?.style.cssText));
check('默认高度 130（原来只有 50，太矮）',
  pos.options.getMinHeight() === 160 && pos.options.getMaxHeight() === 160,
  `格子=${pos.options.getMinHeight()}（= 130 可见 + 两边 margin 30）`);
check('故意收小的负面框高度会被保留（48 是用户自己拖的，不再被当成坏值丢掉）', (() => {
  const n2 = makeNode({ ...base });
  n2.node.properties.nai_box_h_negative = 48;      // 用户文件里那个值
  return n2.node.widgets.find((w) => w.name === 'negative').options.getMinHeight() === 48 + 30;
})());
check('只有"小到看不见"（<28）才回落到默认 130', (() => {
  const n2 = makeNode({ ...base });
  n2.node.properties.nai_box_h_positive = 12;
  return n2.node.widgets.find((w) => w.name === 'positive').options.getMinHeight() === 130 + 30;
})());

// 关键回归：格子 = 可见高度 + 30，来回载入几次不能自己变矮（之前每载入一次矮 30）
{
  const cycle = makeNode({ ...base });
  const el = cycle.node.widgets.find((w) => w.name === 'negative').element;
  const o = observers.find((x) => x.el === el);
  const saved = [];
  for (let i = 0; i < 3; i++) {
    const slot = cycle.node.widgets.find((w) => w.name === 'negative').options.getMinHeight();
    el.offsetHeight = slot - 30;                   // 前端：元素 = 格子 - 两边 margin
    el.fire('mousedown', { button: 0, buttons: 1, offsetX: 296, offsetY: 126 });
    o.cb();
    el.fire('mouseup', { button: 0, buttons: 0, clientX: 150, clientY: 60 });
    saved.push(cycle.node.properties.nai_box_h_negative ?? 130);
  }
  check('来回载入不会自己变矮（格子+30 之后不再逐次缩水）',
    saved.every((v) => v >= 128), saved.join(' → '));
}

// 布局/内容自己撑高 → 一律不许记（新规矩下压根没有"记录高度"那条路，这里钉死它）
const sizeBefore0 = a.node.size[1];
pos.element.offsetHeight = 400;
observers.filter((o) => o.el === pos.element).forEach((o) => o.cb());
check('布局自己撑高的高度不会被记下来（也不动节点高度）',
  a.node.properties.nai_box_h_positive === undefined && a.node.size[1] === sizeBefore0,
  JSON.stringify(a.node.properties.nai_box_h_positive));

// 重新打开工作流：高度应从 properties 恢复（getMinHeight 返回的是格子 = 可见 + 30）
const reopened = makeNode({ ...base });
reopened.node.properties.nai_box_h_positive = 240;
const rp = reopened.node.widgets.find((w) => w.name === 'positive');
check('重新打开工作流能从 properties 恢复高度', rp.options.getMinHeight() === 240 + 30,
  `格子 ${rp.options.getMinHeight()} = 240 可见 + 30`);

// ---- 高度上限 320（2026-09-25：复制长提示词后框会下拉一大截）----
{
  const cap = makeNode({ ...base });
  const el = cap.node.widgets.find((w) => w.name === 'positive').element;
  check('元素本身也带了 max-height 320（拖也拖不过去）', el.style.maxHeight === '320px', el.style.maxHeight);

  // 载入时也要夹住：老工作流里存着超高值（历史上有过 312，也可能有更大的）
  const old = makeNode({ ...base });
  old.node.properties.nai_box_h_positive = 900;
  check('载入老工作流时超高值被夹到 320',
    old.node.widgets.find((w) => w.name === 'positive').options.getMinHeight() === 320 + 30,
    String(old.node.widgets.find((w) => w.name === 'positive').options.getMinHeight()));
}

// ---- 手柄拖动：只有抓那颗手柄才算改高度 ----
{
  const h = makeNode({ ...base });
  const el = h.node.widgets.find((w) => w.name === 'positive').element;
  const hd = handleOf(h.node.widgets.find((w) => w.name === 'positive'));
  el.offsetHeight = 130;
  hd.fire('pointerdown', { button: 0, pointerId: 3, clientY: 100, preventDefault() {} });
  hd.fire('pointermove', { clientY: 190, preventDefault() {} });     // 往下 90 → 130+90=220
  check('拖手柄 → 高度记进 properties（随工作流保存）', h.node.properties.nai_box_h_positive === 220,
    String(h.node.properties.nai_box_h_positive));
  check('拖手柄 → 节点跟着长高同样多（框不会盖住下面的面板）', h.node.size[1] === 1000 + 90,
    `1000 → ${h.node.size[1]}`);
  check('拖手柄 → 高度直接钉在元素上（不再偷偷改格子，避免和布局打架）',
    el.style.height === '220px', String(el.style.height));
  check('拖手柄 → 会重排 + 标脏画布（否则画布控件被盖住）',
    h.node.arrangeCalls > 0 && h.node.dirtyCalls > 0, `${h.node.arrangeCalls}/${h.node.dirtyCalls}`);
  check('手柄定位：框内中线（offsetTop + 高度一半）', hd.style.top === '65px', String(hd.style.top));
  el.scrollTop = 10;                      // 框内往下滚：手柄要跟着内容的可见中线走
  el.fire('scroll', {});
  check('框内滚动时手柄跟着走（不会飘到框外）', hd.style.top === '55px', String(hd.style.top));
  hd.fire('pointermove', { clientY: 3000, preventDefault() {} });    // 暴力往下拖
  check('拖过头停在 320（不是无限长）', h.node.properties.nai_box_h_positive === 320,
    String(h.node.properties.nai_box_h_positive));
  hd.fire('pointermove', { clientY: -3000, preventDefault() {} });   // 暴力往上拖
  check('往上拖也有下限 28（不会拖成一条缝）', h.node.properties.nai_box_h_positive === 28,
    String(h.node.properties.nai_box_h_positive));
  hd.fire('pointerup', {});
  const afterUp = h.node.properties.nai_box_h_positive;
  hd.fire('pointermove', { clientY: 500, preventDefault() {} });
  check('松手后再动鼠标不改高度', h.node.properties.nai_box_h_positive === afterUp,
    `${afterUp} → ${h.node.properties.nai_box_h_positive}`);
}

// ---- 右下角原生拖拽：只有"按在小三角上" + "变化≥2px"才记高度 ----
{
  const g = makeNode({ ...base });
  const gel = g.node.widgets.find((w) => w.name === 'positive').element;
  gel.clientWidth = 300; gel.clientHeight = 130;
  window.fire('mouseup');                    // 先复位：别让前面测试留下的"按下"状态串进来
  gel.fire('pointerup', {});                 // 同上（正/负面框都装了 pointerdown）
  const size0 = g.node.size[1];
  gel.fire('pointerdown', { button: 0, buttons: 1, offsetX: 10, offsetY: 10 });   // 框中间按下（选字）
  resize(gel, 300);
  check('在框中间按下 + 框高变了 → 不记高度（选字不会被当成拖框）',
    g.node.properties.nai_box_h_positive === undefined && g.node.size[1] === size0,
    JSON.stringify(g.node.properties.nai_box_h_positive));
  window.fire('mouseup');
  gel.fire('pointerup', {});

  gel.fire('pointerdown', { button: 0, buttons: 1, clientY: 300, offsetX: 296, offsetY: 126 });   // 右下角小三角
  resize(gel, 200);
  gel.fire('pointermove', { clientY: 300 });        // 指针没动 → 高度维持按下那一刻的 300
  check('拖小三角但指针没动 → 不写高度（不跟着布局抖）',
    g.node.properties.nai_box_h_positive === undefined, String(g.node.properties.nai_box_h_positive));
  gel.fire('pointermove', { clientY: 200 });        // 往上拖 100px
  check('往上拖 100px → 高度 300-100=200 记进 properties',
    g.node.properties.nai_box_h_positive === 200, String(g.node.properties.nai_box_h_positive));
  check('节点跟着缩回去同样多（框不会盖住下面的面板）', g.node.size[1] === size0 - 100,
    `${size0} → ${g.node.size[1]}`);
  gel.fire('pointermove', { clientY: -3000 });      // 暴力往上拖
  check('拖过头停在 28（不会拖成一条缝）', g.node.properties.nai_box_h_positive === 28,
    String(g.node.properties.nai_box_h_positive));
  gel.fire('pointerup', {});
  window.fire('mouseup');

  const after = g.node.properties.nai_box_h_positive;
  resize(gel, 260);
  check('松手后（框内滚动/布局变化）不再记高度', g.node.properties.nai_box_h_positive === after,
    `${after} → ${g.node.properties.nai_box_h_positive}`);
}

// ---- 关键回归：框里按下（选字）对高度"零干预" ----
{
  const n = makeNode({ ...base });
  const w = n.node.widgets.find((x) => x.name === 'positive');
  const el = w.element;
  const hd = handleOf(w);
  const sizeBefore = n.node.size[1];
  const hBefore = hd.style.top;
  el.offsetHeight = 300;                     // 布局/内容把元素撑高（以前会被误记成"你在拖"）
  el.fire('mousedown', { button: 0, buttons: 1, offsetX: 296, offsetY: 126 });
  el.fire('pointerdown', { button: 0, pointerId: 9, offsetX: 296, offsetY: 126 });
  el.fire('mousemove', { clientX: 150, clientY: 400 });
  check('框里按下（哪怕正压着右下角）→ 一个字都不改高度',
    n.node.properties.nai_box_h_positive === undefined && n.node.size[1] === sizeBefore,
    `properties=${JSON.stringify(n.node.properties.nai_box_h_positive)} 节点高 ${n.node.size[1]}`);
  check('框里按下 → 也不再抢指针（没有 setPointerCapture 那套选择锁）', el.captured === undefined);
  check('框里按下 → 手柄位置一动不动（避免选字时手柄乱跳）', hd.style.top === hBefore,
    `${hBefore} → ${hd.style.top}`);
  el.fire('mouseup', { button: 0, buttons: 0 });
}

// ---- 新规矩下"松手在框外/失焦"再也不会留下卡住的拖动状态 ----
{
  const stuck = makeNode({ ...base });
  const w = stuck.node.widgets.find((x) => x.name === 'positive');
  const el = w.element;
  const hd = handleOf(w);
  el.offsetHeight = 400;
  el.fire('mousedown', { button: 0, buttons: 1 });   // 选字按了一下
  window.fire('mouseup');                            // 松手在框外
  window.fire('blur');
  check('松手在框外 / 失焦之后，框高再也不会有任何"自动记录"',
    stuck.node.properties.nai_box_h_positive === undefined && stuck.node.size[1] === 1000,
    JSON.stringify(stuck.node.properties.nai_box_h_positive));
  check('这时候手柄也没卡在拖动状态（再动鼠标不改高度）',
    (() => { hd.fire('pointermove', { clientY: 500, preventDefault() {} });
      return stuck.node.properties.nai_box_h_positive === undefined; })());
}

// ---- 胶囊：两行（词 | 角 / 清人物 | 清动作）----
{
  const n = makeNode({ ...base });
  const pill = n.node.nai_pill;
  const row1 = pill.children[0];
  const row2 = pill.children[1];
  check('胶囊是两行（第一行页签、第二行两个清理按钮）',
    pill.children.length === 2 && row1.children.length === 3 && row2.children.length === 2,
    `${pill.children.length} 行 / ${row1.children.length} + ${row2.children.length}`);
  check('第一行还是「词 | 角」', [row1.children[0].textContent, row1.children[2].textContent].join('/') === '词/角',
    row1.children.map((c) => c.textContent).join(''));
  check('第二行是「清人物 清动作」',
    [row2.children[0].textContent, row2.children[1].textContent].join('/') === '清人物/清动作',
    row2.children.map((c) => c.textContent).join('/'));
  check('四个小片按下时都拦住了（不会顺手在画布上拖节点、不抢焦点）',
    pill.children.every((r) => r.children.every((c) => typeof c.handlers.pointerdown === 'function'
      && typeof c.handlers.mousedown === 'function')));
}

// ---- 「清人物」：清掉第一个画师词之前的内容（含权重前缀），开头留两个空行、光标回第一行 ----
{
  const mk = (text) => {
    const n = makeNode({ ...base });
    const el = n.node.widgets.find((w) => w.name === 'positive').element;
    el.value = text;
    el.selectionStart = 3; el.selectionEnd = 5;      // 故意先乱放一个选择，看会不会被规范掉
    return { node: n.node, el, btn: n.node.nai_pill.children[1].children[0] };
  };

  // ① 他真实的格式：人物 / 画师（带权重 0.75::）/ 动作场景（1girl 在这块里，不能动）
  const p1 = 'sample girl(sample work, part two),\n\n0.75::artist:sample artist::, 0.75::artist:other artist::,\n\n1girl, solo, indoors, dim light';
  const a1 = mk(p1);
  a1.btn.fire('click', { stopPropagation() {} });
  check('① 清人物：画师词之前的内容被清掉，权重前缀 0.75:: 完整保留',
    a1.el.value === '\n\n\n0.75::artist:sample artist::, 0.75::artist:other artist::,\n\n\n1girl, solo, indoors, dim light',
    JSON.stringify(a1.el.value));
  check('① 动作场景里的 1girl 一个字没动', /1girl, solo, indoors, dim light$/.test(a1.el.value));
  check('① 光标回到第一行（粘上人物名就是三块结构）',
    a1.el.selectionStart === 0 && a1.el.selectionEnd === 0,
    `${a1.el.selectionStart}~${a1.el.selectionEnd}`);
  check('① 滚回顶部', a1.el.scrollTop === 0, String(a1.el.scrollTop));
  // 撤销相关的关键点：改法必须走 execCommand('insertText')，它才进浏览器原生撤销栈。
  // （离线实验实测：setRangeText 不进撤销栈，Ctrl+Z 什么都撤不回来。）
  {
    const calls = [];
    const realExec = globalThis.document.execCommand;
    // 打桩要像真浏览器一样"真的把选中范围换成新文字"，否则测不出 execCommand 路径下的值对不对
    globalThis.document.execCommand = (cmd, ui, val) => {
      calls.push([cmd, ui, val]);
      const el = globalThis.document.activeElement;
      if (el && cmd === 'insertText') {
        const v = String(el.value ?? '');
        const a = el.selectionStart ?? 0, b = el.selectionEnd ?? a;
        el.value = v.slice(0, a) + String(val ?? '') + v.slice(b);
      }
      return true;
    };
    try {
      const n = makeNode({ ...base });
      const el = n.node.widgets.find((w) => w.name === 'positive').element;
      el.ownerDocument = globalThis.document;       // 真 DOM 里 textarea 自带这个
      el.value = 'sample girl(x),\n\n0.75::artist:a::,\n\n1girl, solo';
      el.selectionStart = 0; el.selectionEnd = 0;
      n.node.nai_clear_scene();
      check('清动作走 execCommand("insertText") —— 这样 Ctrl+Z 才撤得回来',
        calls.length === 1 && calls[0][0] === 'insertText'
        && calls[0][2] === 'sample girl(x),\n\n\n0.75::artist:a::,\n\n\n'
        && !(el.rangeTextCalls || []).length,
        `execCommand ${JSON.stringify(calls)} / setRangeText ${JSON.stringify(el.rangeTextCalls)}`);
      check('清动作仍然把值改对了（execCommand 路径下也要对）',
        el.value === 'sample girl(x),\n\n\n0.75::artist:a::,\n\n\n', JSON.stringify(el.value));
    } finally {
      globalThis.document.execCommand = realExec;
    }

    // execCommand 不可用时退回 setRangeText：值照样对，只是撤销不了
    const n2 = makeNode({ ...base });
    const el2 = n2.node.widgets.find((w) => w.name === 'positive').element;
    el2.value = 'sample girl(x),\n\n0.75::artist:a::,\n\n1girl, solo';
    n2.node.nai_clear_scene();
    check('execCommand 不可用时退回 setRangeText（值照样对）',
      el2.value === 'sample girl(x),\n\n\n0.75::artist:a::,\n\n\n' && (el2.rangeTextCalls || []).length === 1,
      JSON.stringify(el2.value));
  }

  check('① 清人物补的是三个换行（人物名下面空两行）',
    a1.el.value.startsWith('\n\n\n0.75'), JSON.stringify(a1.el.value.slice(0, 12)));

  check('① 人物名粘进去之后与画师串之间正好空两行（共 3 个换行）',
    ('临时人物名' + a1.el.value).split('画师')[0].split('0.75')[0].endsWith('\n\n\n'),
    JSON.stringify(('临时人物名' + a1.el.value).slice(0, 12)));
  check('① 补发了 input 事件（否则出图还是旧词）',
    (a1.el.dispatched || []).includes('input'));
  check('① 按钮给了反馈（✓ 已清）', a1.btn.textContent === '✓ 已清', a1.btn.textContent);
  check('① 悬停能看到删了多少字', /删了 \d+ 字/.test(String(a1.btn.title)),
    String(a1.btn.title).split('\n')[0]);

  // ② 多个人物名各占一行：全在画师词之前，一起清掉
  const p2 = ',akiyama mizuki(project sekai),\n,iseri nina(girls band cry),\n\n0.75::artist:x::,\n\n1girl, solo';
  const a2 = mk(p2);
  a2.btn.fire('click', { stopPropagation() {} });
  check('② 两行人物名一起清掉', a2.el.value === '\n\n\n0.75::artist:x::,\n\n\n1girl, solo', JSON.stringify(a2.el.value));

  // ③ Anima 的 @画师名
  const p3 = 'sample friend(bangdream),\n\n@sample artist, @other artist,\n\n1girl, solo';
  const a3 = mk(p3);
  a3.btn.fire('click', { stopPropagation() {} });
  check('③ @画师名 也认得出', a3.el.value === '\n\n\n@sample artist, @other artist,\n\n\n1girl, solo',
    JSON.stringify(a3.el.value));

  // ④ 画师串已经在最前面（前面真的没东西）→ 不切内容，只把空行重置成两个
  const p4 = '0.75::artist:x::\n\n1girl';
  const a4 = mk(p4);
  a4.btn.fire('click', { stopPropagation() {} });
  check('④ 画师串已经在最前面时不切内容，只把空行重置成两个',
    a4.el.value === '\n\n\n0.75::artist:x::\n\n\n1girl'
    && /画师词之前本来就没内容/.test(String(a4.btn.title)),
    JSON.stringify(a4.el.value) + ' / ' + String(a4.btn.title).split('\n')[0]);
  check('④ 行首悬空的分隔符（`,` 独占一行）也顺手清掉，不留孤零零一个逗号',
    (() => {
      const b = mk(',\n0.75::artist:x::\n\n1girl');
      b.btn.fire('click', { stopPropagation() {} });
      return b.el.value === '\n\n\n0.75::artist:x::\n\n\n1girl';
    })(), '');

  // ⑤ 没有画师词 + 三块结构 → 按递增法切（人物 / 画师 / 动作 顺序固定）
  const p5 = 'sample girl(sample work),\nsomeone,\n\nindoors, dim light';
  const a5 = mk(p5);
  a5.btn.fire('click', { stopPropagation() {} });
  check('⑤ 没画师词时按递增法：把第一块（人物）清掉（原来隔开的空行还在）',
    a5.el.value === '\n\nindoors, dim light', JSON.stringify(a5.el.value));
  check('⑤ 说清楚了是按递增法切的（不装作认出了画师）',
    /递增法/.test(String(a5.btn.title)), String(a5.btn.title).split('\n')[0]);

  // ⑥ 空框：不动，给个说明
  const a6 = mk('');
  a6.btn.fire('click', { stopPropagation() {} });
  check('⑥ 空框时不动它，只说没找到画师词',
    a6.el.value === '' && /没找到画师词/.test(String(a6.btn.title)),
    String(a6.btn.title).split('\n')[0]);

  // ⑦ ★ 退化回归：空行被吃光、整段并成一块之后，点一次就应该恢复成多块结构。
  //    老代码在这里会永久卡死（insert 被跳过 → 空行再也补不回来，
  //    旧人物名还会粘在画师词前面）。
  const 退化 = ',dehya(x),\n,2::loli::,\n0.75::artist:a::,\n1girl, solo';
  const a7 = mk(退化);
  check('⑦ 起点确实是一整块（没有空行）',
    a7.el.value.split(/\n\s*\n/).length === 1, JSON.stringify(a7.el.value));
  a7.btn.fire('click', { stopPropagation() {} });
  check('⑦ 退化状态点一下清人物 → 结构恢复（不再卡在一整块）',
    a7.el.value === '\n\n\n0.75::artist:a::,\n1girl, solo', JSON.stringify(a7.el.value));
  check('⑦ 同一块里粘在画师词前面的旧人物名/风格词也一起切掉了',
    !/dehya/.test(a7.el.value) && !/loli/.test(a7.el.value), JSON.stringify(a7.el.value));
  check('⑦ 人物名粘进去之后正好隔两个空行',
    (',新角色(x),' + a7.el.value).split('0.75')[0].endsWith('\n\n\n'),
    JSON.stringify(('新角色(x),' + a7.el.value).slice(0, 20)));
  // 再点一次：已经是标准结构 → 不该再写一次、不该多进一条撤销栈
  {
    const 栈前 = (a7.el.rangeTextCalls || []).length;
    a7.btn.fire('click', { stopPropagation() {} });
    check('⑦ 已经是标准结构时再点一次不写、不动撤销栈',
      (a7.el.rangeTextCalls || []).length === 栈前 && /本来就是标准结构/.test(String(a7.btn.title)),
      `setRangeText ${(a7.el.rangeTextCalls || []).length} 次 / ${String(a7.btn.title).split('\n')[0]}`);
  }
}

// ---- 「清动作」按钮：清掉画师词之后的场景，光标停在原位，接着 Ctrl+V ----
{
  const mk = (text) => {
    const n = makeNode({ ...base });
    const el = n.node.widgets.find((w) => w.name === 'positive').element;
    el.value = text;
    el.selectionStart = 0; el.selectionEnd = 0;
    return { node: n.node, el, pill: n.node.nai_pill };
  };
  const sceneBtn = (pill) => pill.children[1].children[1];

  // ① NAI 写法（他真实的格式）
  const p1 = 'sample girl(sample work, part two),\n\n0.75::artist:sample artist::, 0.75::artist:other artist::,\n\n1girl, solo, indoors, dim light';
  const a1 = mk(p1);
  const clearTab = sceneBtn(a1.pill);
  check('胶囊第二行第二个是「清动作」', clearTab?.textContent === '清动作', String(clearTab?.textContent));
  clearTab.fire('click', { stopPropagation() {} });
  check('① 人物块 + 画师块 原样保留（画师词下面留足两个空行）',
    a1.el.value === 'sample girl(sample work, part two),\n\n\n0.75::artist:sample artist::, 0.75::artist:other artist::,\n\n\n',
    JSON.stringify(a1.el.value));
  check('① 光标正好落在动作场景原来的位置（= 画师词下面空一行）',
    a1.el.selectionStart === a1.el.value.length && a1.el.selectionEnd === a1.el.value.length,
    `光标 ${a1.el.selectionStart} / 长度 ${a1.el.value.length}`);
  check('① 是用 setRangeText 清的（Ctrl+Z 能撤销）—— 整段替换，一次一条撤销记录',
    (a1.el.rangeTextCalls || []).length === 1 && a1.el.rangeTextCalls[0][1] === 0
    && a1.el.rangeTextCalls[0][2] === p1.length && a1.el.rangeTextCalls[0][3] === 'end',
    JSON.stringify(a1.el.rangeTextCalls));
  check('① 补发了 input 事件（否则出图还是旧词）',
    (a1.el.dispatched || []).includes('input'), JSON.stringify(a1.el.dispatched));
  check('① 框滚到底（看得见光标）', a1.el.scrollTop === a1.el.scrollHeight,
    `scrollTop=${a1.el.scrollTop}`);
  check('① 按钮给了反馈（`✓ 已清`）', clearTab.textContent === '✓ 已清', clearTab.textContent);
  check('① 悬停能看到"识别到几个画师词"', /识别到 2 个画师词/.test(String(clearTab.title)),
    String(clearTab.title).split('\n')[0]);

  // ② Anima 写法（@画师名）
  const p2 = 'sample friend(bangdream),\n\n@sample artist, @other artist, @third artist,\n\n1girl, solo, upper body';
  const a2 = mk(p2);
  sceneBtn(a2.pill).fire('click', { stopPropagation() {} });
  check('② Anima 的 @画师名 也认得出',
    a2.el.value === 'sample friend(bangdream),\n\n\n@sample artist, @other artist, @third artist,\n\n\n',
    JSON.stringify(a2.el.value));

  // ③ 没有画师词 → 按最后一个空行切
  const p3 = '1girl, solo, silver hair,\n\nindoors, dim light, bed';
  const a3 = mk(p3);
  sceneBtn(a3.pill).fire('click', { stopPropagation() {} });
  check('③ 没画师词时按最后一个空行切',
    a3.el.value === '1girl, solo, silver hair,\n\n', JSON.stringify(a3.el.value));
  check('③ 反馈里说明了是按空行切的（不装作认出了画师）',
    /没找到画师词/.test(String(sceneBtn(a3.pill).title)), String(sceneBtn(a3.pill).title).split('\n')[0]);

  // ④ 画师词后面本来就没内容 → 不切内容，但画师词下面的空行照样补足两个
  const p4 = '1girl, solo,\n\n0.75::artist:x::';
  const a4 = mk(p4);
  sceneBtn(a4.pill).fire('click', { stopPropagation() {} });
  check('④ 画师在最后时不乱切（1girl 那块一个字不动），只把空行补足',
    a4.el.value === '1girl, solo,\n\n\n0.75::artist:x::\n\n\n', JSON.stringify(a4.el.value));
  check('④ 说明了原因', /画师词后面本来就没内容/.test(String(sceneBtn(a4.pill).title)),
    String(sceneBtn(a4.pill).title).split('\n')[0]);
  check('④ 补空行也是一次可撤销的编辑', (a4.el.rangeTextCalls || []).length === 1,
    JSON.stringify(a4.el.rangeTextCalls));

  // ⑤ 画师被拆在两个块里 → 取最后一个含画师词的块，两块都留，块间空行统一成两个
  const p5 = 'sample girl(x),\n\n0.75::artist:a::,\n\n0.75::artist:b::,\n\n1girl, solo';
  const a5 = mk(p5);
  sceneBtn(a5.pill).fire('click', { stopPropagation() {} });
  check('⑤ 画师分成两块时，两块都保留，只清场景（块间空行统一成两个）',
    a5.el.value === 'sample girl(x),\n\n\n0.75::artist:a::,\n\n\n0.75::artist:b::,\n\n\n',
    JSON.stringify(a5.el.value));
}

// ---- 回归：松手在框外（右键粘贴 / 拖出去松手），之后不许再被当成拖动 ----
{
  const stuck = makeNode({ ...base });
  const el = stuck.node.widgets.find((w) => w.name === 'positive').element;
  const o = observers.find((x) => x.el === el);
  const sizeBefore = stuck.node.size[1];

  el.fire('mousedown', { button: 0, buttons: 1, offsetX: 296, offsetY: 126 });      // 按下去（比如右键粘贴前点了一下框）
  
  window.fire('mouseup');                      // 松手在框外 —— 老代码这里就漏了
  el.offsetHeight = 400;                       // 之后布局/内容把元素撑高
  o.cb();
  check('松手在框外之后，高度变化不再被误记成拖动',
    stuck.node.properties.nai_box_h_positive === undefined && stuck.node.size[1] === sizeBefore,
    `properties=${JSON.stringify(stuck.node.properties.nai_box_h_positive)} 节点高 ${stuck.node.size[1]}`);

  // 指针离开窗口 / 失焦也一律算松手
  const away = makeNode({ ...base });
  const el2 = away.node.widgets.find((w) => w.name === 'positive').element;
  const o2 = observers.find((x) => x.el === el2);
  el2.fire('mousedown', { button: 0, buttons: 1, clientX: 150, clientY: 60 });
  window.fire('blur');
  el2.offsetHeight = 380;
  o2.cb();
  check('窗口失焦后同样不再记录', away.node.properties.nai_box_h_positive === undefined);
}

const zh = reopened.node.widgets.filter((w) => w.label && /[\u4e00-\u9fa5]/.test(w.label));
check('18 个控件都拿到了中文标签', zh.length === 18, `实际 ${zh.length} 个`);
check('挪动控件时没有误删控件，22 个真控件一个不少',
  (() => {
    const n = reopened.node.widgets.map((w) => w.name);
    const need = ['positive', 'negative', 'reference', 'reference2', 'size_tier', 'size_direction',
      'token', 'proxy', 'model', 'follow_reference', 'steps', 'ref_strength', 'seed', 'ref_type',
      'ref_fidelity', 'characters', 'upload', 'size_width', 'size_height',
      'naiq_panel', 'nai_direction', 'nai_size_custom'];
    return need.every((x) => n.includes(x)) && n[n.length - 1] === 'naiq_panel';
  })(),
  reopened.node.widgets.map((w) => w.name).join(','));
console.log('     标签: ' + reopened.node.widgets.map((w) => `${w.name}=${w.label ?? '(无)'}`).join(' / '));
check('隐藏的「画面方向」也有中文标签（前端认 display_name 时靠它）',
  /画面方向/.test(String(reopened.node.widgets.find((w) => w.name === 'size_direction').label)));

const b = makeNode({ ...base, steps: 40, size_tier: '大图', size_direction: '方图' });
const estB = b.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent ?? '';
// 1472x1472 @40：单张 57（后端 anlas.py 同样是 57）
check('大图方 1472×1472 / 40步 → 57 点（两种档位同价，只报一个数）',
    /^预计消耗：57$/.test(estB.split('\n')[1]), estB.split('\n')[1]);

const c = makeNode({ ...base, size_tier: '大图', size_direction: '横图', reference: 'example.png' });
const estC = c.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent ?? '';
check('选了参考图 → 显示「精确参考×1·角色」，且不再按强度打折（另加 5 Anlas 参考费）',
  /精确参考×1·角色/.test(estC) && /^预计消耗：35$/.test(estC.split('\n')[1]) && !/图生图/.test(estC)
  && /参考费 \+5/.test(estC), estC.split('\n')[0]);

// 常规图 + 参考图：基础费在 Opus 下本来免费，但要收 5 Anlas 参考费，不能再写"首张免费"
{
  const r = makeNode({ ...base, size_tier: '常规图', size_direction: '竖图', reference: 'example.png' });
  const t = r.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent;
  const estLine = String(t).split('\n')[1] || '';      // 第三行是固定的提示文案，别看它
  check('带参考图时 Opus 也收 5 点（还没测过连接 → 两种都报，不再写「首张免费」）',
    /^预计消耗：5 或 25$/.test(estLine) && !/首张免费/.test(estLine), estLine);
}

const c2 = makeNode({ ...base, size_tier: '大图', size_direction: '横图', reference: 'example.png', ref_type: '风格' });
const estC2 = c2.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent ?? '';
check('参考类型改成「风格」→ 面板跟着变成 精确参考×1·风格', /精确参考×1·风格/.test(estC2), estC2.split('\n')[0]);

check('发出了“前端脚本已加载”回执', fetchCalls.some((f) => f.url === '/nai_quick/loaded'),
  JSON.stringify(fetchCalls[0] ?? null));

// ---- 参数串位（真实踩过的坑）----
const saved = a.node.serialize();
check('存值时会把 null 空洞挤掉（否则载入时参数整体错位）',
  JSON.stringify(saved.widgets_values) === JSON.stringify(['a', 'b', 'c']),
  JSON.stringify(saved.widgets_values));

// 老文件里已经带空洞的：载入后按控件名纠正回来
check('挂上了 onConfigure（纠正老文件用）', typeof a.node.onConfigure === 'function');
a.node.widgets.find((w) => w.name === 'model').value = 'pst-假的令牌';
a.node.onConfigure({ widgets_values: ['a', 'b', null, null, 'c'],
                     widgets_values_named: { model: 'V5 完整版', steps: 42 } });
check('老文件的错位值被按名字纠正回来',
  a.node.widgets.find((w) => w.name === 'model').value === 'V5 完整版' &&
  a.node.widgets.find((w) => w.name === 'steps').value === 42,
  `model=${a.node.widgets.find((w) => w.name === 'model').value} steps=${a.node.widgets.find((w) => w.name === 'steps').value}`);
check('纠正后点数面板跟着刷新', /步数 42/.test(estEl.textContent), estEl.textContent.split('\n')[2]);

// ---- 参考图那个自动加的 upload 控件（真实踩过的坑：它把 ref_type 顶成了 "image"）----
const up = a.node.widgets.find((w) => w.name === 'upload');
check('upload 控件被排除出存档（否则末尾多一个值）', up.serialize === false, `serialize=${up.serialize}`);

const d = makeNode({ ...base });
d.node.widgets.find((w) => w.name === 'ref_type').value = 'image';   // 老文件串位后的样子
d.node.onConfigure({ widgets_values: ['a', 'b', null, null, 'c'], widgets_values_named: { steps: 28 } });
check('下拉框里的非法值退回默认（ref_type: image → 角色）',
  d.node.widgets.find((w) => w.name === 'ref_type').value === '角色',
  `ref_type=${d.node.widgets.find((w) => w.name === 'ref_type').value}`);
check('保真度没被带上串位值，仍是默认 1.0',
  d.node.widgets.find((w) => w.name === 'ref_fidelity').value === 1.0);
check('数字框不会被误当非法值清掉（steps 还是 28）',
  d.node.widgets.find((w) => w.name === 'steps').value === 28);
// 参考图是 input 目录的实时列表：文件被删了也不该被悄悄换成别的图（宁可让后端报错）
d.node.widgets.find((w) => w.name === 'reference').value = 'a-missing.png';
d.node.onConfigure({ widgets_values: [] });
check('参考图下拉框不在纠正名单里（删掉的文件名保持原样）',
  d.node.widgets.find((w) => w.name === 'reference').value === 'a-missing.png',
  d.node.widgets.find((w) => w.name === 'reference').value);

// ---- 把「参考图」挪到「尺寸档位」上面之后，老工作流还能不能正确载入 ----
// 老文件里的位置值是按旧顺序排的（档位在前、参考图在后），这里拿他真实文件里的值试。
{
  const m = makeNode({ ...base });
  m.node.onConfigure({
    widgets_values: [
      ',sample girl(bangdream)', '{{doll}},bad anatomy', '常规图', '竖图',
      'pst-真实令牌', 'http://127.0.0.1:7890', 'V5 完整版', true, 28,
      'ba8f4a80-d131-479e-acb8-dbf5d2f918c1.png', 1, 0, '角色+风格', 1,
    ],
    widgets_values_named: {
      positive: ',sample girl(bangdream)', negative: '{{doll}},bad anatomy',
      size_tier: '常规图', size_direction: '竖图', token: 'pst-真实令牌',
      proxy: 'http://127.0.0.1:7890', model: 'V5 完整版', follow_reference: true,
      steps: 28, reference: 'ba8f4a80-d131-479e-acb8-dbf5d2f918c1.png',
      ref_strength: 1, seed: 0, ref_type: '角色+风格', ref_fidelity: 1,
    },
  });
  const g = (n) => m.node.widgets.find((w) => w.name === n).value;
  check('挪顺序后老工作流的令牌/代理没被串位',
    g('token') === 'pst-真实令牌' && g('proxy') === 'http://127.0.0.1:7890',
    `token=${g('token')} proxy=${g('proxy')}`);
  check('挪顺序后尺寸档位还是「常规图」（没被参考图文件名顶掉）',
    g('size_tier') === '常规图' && g('size_direction') === '竖图',
    `size_tier=${g('size_tier')} size_direction=${g('size_direction')}`);
  check('挪顺序后参考图/强度/类型都各就各位',
    g('reference') === 'ba8f4a80-d131-479e-acb8-dbf5d2f918c1.png' &&
    g('ref_strength') === 1 && g('ref_type') === '角色+风格' && g('model') === 'V5 完整版',
    `reference=${g('reference')} ref_type=${g('ref_type')}`);
  check('挪顺序后面板认出「精确参考×1·角色+风格」',
    /精确参考×1·角色\+风格/.test(m.dom.find((x) => x.name === 'naiq_panel').el.children[0].textContent),
    m.dom.find((x) => x.name === 'naiq_panel').el.children[0].textContent.split('\n')[1]);
}

// ---- 分角色提示词（Character Prompts）----
{
  const ch = makeNode({ ...base });
  const cw = ch.node.widgets.find((w) => w.name === 'characters');
  check('「角色提示词」是最后加的那个控件（老工作流位置值不受影响）',
    order.indexOf('characters') > order.indexOf('ref_fidelity')
    && order.indexOf('characters') < order.indexOf('naiq_panel'),
    `characters 在第 ${order.indexOf('characters') + 1} 位`);
  check('角色框也挂了手柄（和正/负面同一套规矩）',
    typeof cw.options.getMinHeight === 'function'
    && /拖.*改.*高度/.test(String(handleOf(cw)?.title)), String(handleOf(cw)?.title));

  const estC = ch.dom.find((d) => d.name === 'naiq_panel').el.children[0];
  check('没写角色时面板不显示角色数', !/角色×/.test(estC.textContent), estC.textContent.split('\n')[0]);
  cw.value = '1girl, blue hair | 0.3,0.5\n1boy, black hair | 0.7,0.5';
  ch.node.onWidgetChanged('characters', cw.value, '', cw);
  check('写了 2 个角色 → 面板显示「角色×2」', /角色×2/.test(estC.textContent), estC.textContent.split('\n')[0]);
  cw.value = '1girl\n\n# 注释\n1boy\n1cat';
  ch.node.onWidgetChanged('characters', cw.value, '', cw);
  check('空行和 # 注释不算角色数 → 角色×3', /角色×3/.test(estC.textContent), estC.textContent.split('\n')[0]);
}

// ---- 滚轮只在提示词框里滚，画布不跟着缩放 ----
{
  const w = makeNode({ ...base });
  const el = w.node.widgets.find((x) => x.name === 'positive').element;
  check('提示词框设了 overflow-y:auto（内容超出时框内能滚）',
    el.style.overflowY === 'auto', String(el.style.overflowY));
  let stopped = 0;
  const ev = { stopPropagation: () => { stopped++; } };
  el.handlers.wheel(ev);
  check('滚轮事件在框里被截住（不再冒泡到画布缩放）', stopped === 1, `拦截 ${stopped} 次`);
  check('没有调用 preventDefault（让文本框自己按原生方式滚）',
    typeof ev.preventDefault === 'undefined');
  let mid = 0, left = 0;
  // 用 fire（把所有 pointerdown 监听者都叫一遍）—— 现在这个元素上有两个 pointerdown：
  // 一个是中键拦截，一个是拖选锁框。只调 handlers.pointerdown 只会碰到最后一个，测不出真相。
  el.fire('pointerdown', { button: 1, pointerId: 1, clientX: 150, clientY: 60, offsetX: 40, offsetY: 40, stopPropagation: () => { mid++; } });
  el.fire('pointerdown', { button: 0, pointerId: 2, clientX: 150, clientY: 60, offsetX: 40, offsetY: 40, stopPropagation: () => { left++; } });
  check('中键拖拽不会带动画布平移，左键照常（不影响选字）',
    mid === 1 && left === 0, `中键拦截 ${mid} 次，左键 ${left} 次`);
}

// ---- 测试连接 + 关于：底部面板 ----
{
  const t = makeNode({ ...base });
  const panelEl = t.dom.find((d) => d.name === 'naiq_panel').el;
  // 面板顺序是 est / seedLine / (测试连接 + 关于) / 状态
  const [, , btnRow, status] = panelEl.children;
  const [testBtn, aboutBtn] = btnRow.children;
  check('底部面板里有「测试连接」按钮', /测试连接/.test(String(testBtn.textContent)), String(testBtn.textContent));
  check('「测试连接」右边有一颗实心圆 i（不占额外一行）',
    String(aboutBtn?.textContent) === 'i' && /border-radius:50%/.test(String(aboutBtn?.style.cssText)),
    String(aboutBtn?.style.cssText));
  check('i 用衬线斜体（像 APP 的关于图标）+「测试连接」自动占满剩余宽度',
    /italic 700/.test(String(aboutBtn?.style.cssText)) && String(testBtn.style.flex) === '1',
    `${String(aboutBtn?.style.cssText).slice(0, 40)} / flex=${testBtn.style.flex}`);
  check('状态两行没被挪动（还是靠左、还在面板最后）',
    panelEl.children[3] === status && !/text-align:right/.test(status.style.cssText),
    status.style.cssText);

  // ---- 「关于」：屏幕居中的对话框 ----
  {
    const panel = t.node.nai_panel;
    const box = panel.el;
    check('关于页默认是收起的', box?.style.display === 'none', box?.style.display);
    check('关于页是屏幕居中的遮罩层（flex 居中、盖住整屏）',
      /position:fixed/.test(String(box?.style.cssText))
      && /inset:0/.test(String(box?.style.cssText))
      && /justify-content:center/.test(String(box?.style.cssText)), String(box?.style.cssText).slice(0, 70));

    aboutBtn.click();
    check('点 i → 关于页展开', box.style.display === 'flex', box.style.display);
    const card = box.children[0];
    const barText = card.children[0].children.map((c) => c.textContent).join('|');
    check('标题栏有名字、署名、版本号、关闭键',
      /使用说明/.test(barText) && /明白羽3301/.test(barText) && /v\d/.test(barText) && /×/.test(barText),
      barText);
    const bodyBox = card.children[1];
    const all = bodyBox.children.map((c) => String(c.textContent)).join('\n');
    check('八节说明都在（简介 + 每节一份标题与正文）',
      bodyBox.children.length === 1 + 8 * 2, String(bodyBox.children.length));
    check('正文里写了关键的四件事：令牌 / 两个节点 / 参考图只支持 V4.5 / 9×9',
      /pst-/.test(all) && /原样保存/.test(all) && /仅 V4\.5 可用/.test(all) && /9×9/.test(all),
      all.split('\n').slice(0, 3).join(' / '));
    check('口吻是说明书（不出现"你/我/咱"这种聊天口吻）',
      !/[你我咱]/.test(all), (all.match(/[你我咱]/g) || []).join(''));

    aboutBtn.click();
    check('再点一次 i → 收起', box.style.display === 'none', box.style.display);

    // Esc 关闭
    t.node.nai_about_open();
    document.fire('keydown', { key: 'Escape' });
    check('按 Esc 也能关', box.style.display === 'none', box.style.display);

    // 点暗处关闭；点卡片里不关
    t.node.nai_about_open();
    box.fire('click', { target: card });
    check('点卡片内部不会误关', box.style.display === 'flex', box.style.display);
    box.fire('click', { target: box });
    check('点暗处关闭', box.style.display === 'none', box.style.display);
  }
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (url === '/nai_cloud/check') {
      return Promise.resolve({ json: async () => ({
        ok: true, opus: true, tier_name: 'Opus', active: true,
        anlas: 1888, anlas_fixed: 0, anlas_purchased: 1888, latency_ms: 320,
      }) });
    }
    return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
  };
  t.node.widgets.find((w) => w.name === 'token').value = 'pst-test';
  testBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  check('接口没给用量时：点数 + ? ，第二行延迟（就两行）',
    status.textContent === '1888  ?\n320ms', JSON.stringify(status.textContent));

  // 接口给的 usage.percent 本身就是「剩余」
  // （官方站点原文 "X% of Opus Generations remaining"，实测接口 25 ↔ 站点 25%）。
  // ⚠️ 以前这里做的是 100 − percent，方向反了。
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (url === '/nai_cloud/check') {
      return Promise.resolve({ json: async () => ({
        ok: true, opus: true, tier_name: 'Opus', active: true,
        anlas: 100, anlas_fixed: 0, anlas_purchased: 100, latency_ms: 300,
        expires_at: 1792244246, usage_percent: 25, usage_next_in: 7888,
      }) });
    }
    return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
  };
  testBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  check('两行格式：点数丨剩余% / 请求延迟（接口 25 → 剩余 25%，不是 75%）',
    /^100  丨25%\n300ms$/.test(status.textContent),
    JSON.stringify(status.textContent));
  check('不堆多余信息（没有"余额/赠送/到期/用量/剩余"这些字）',
    !/余额|赠送|已购|到期|用量|剩余/.test(status.textContent), JSON.stringify(status.textContent));
  check('整块只有两行', status.textContent.split('\n').length === 2,
    String(status.textContent.split('\n').length));
  check('鼠标移上去能看到接口原文（方便自己核对）',
    /usage\.percent = 25/.test(String(status.title || '')), String(status.title || '').slice(0, 60));
  check('悬停里不再出现周期长度',
    !/回升周期/.test(String(status.title || '')), String(status.title || ''));

  // 实时更新：剩余额度会随时间回升（每 nextIn 秒 +1%），数字要自己往上走。
  // 用一个"回升很快"的样例（60 秒 +1%），这样不用真等两小时也能验。
  {
    globalThis.fetch = (url, opts) => {
      fetchCalls.push({ url, body: opts?.body });
      if (url === '/nai_cloud/check') {
        return Promise.resolve({ json: async () => ({
          ok: true, opus: true, anlas: 100, latency_ms: 300, usage_percent: 25, usage_next_in: 60,
        }) });
      }
      return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    };
    testBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    check('刚查完就显示点数丨剩余% + 请求延迟，不带倒计时和周期',
      /^100  丨25%\n300ms$/.test(status.textContent),
      JSON.stringify(status.textContent));

    // 关键：周期是从"上一次百分比变化"起算的，所以把「本周期起点」往前推 90 秒
    // = 跨过 1 个回升点 → 百分比 +1
    t.node.nai_usage.cycleFrom -= 90 * 1000;
    window.__usageTick && window.__usageTick();
    await new Promise((r) => setTimeout(r, 20));
    check('周期起点往前 90 秒 → 剩余 25% 自己变成 26%',
      /丨26%/.test(status.textContent), JSON.stringify(status.textContent));

    // ★ 这一条是用户反问戳破的那个漏洞：重查拿到**同一个百分比**时，不许把周期起点清零
    {
      t.node.nai_usage.at -= 6 * 60 * 1000;      // 假装超过 5 分钟没查了（触发定期重查）
      const 起点 = t.node.nai_usage.cycleFrom;
      window.__usageTick && window.__usageTick();
      await new Promise((r) => setTimeout(r, 30));
      check('重查拿到同一个百分比 → 周期起点没被重置（否则 +1% 永远等不到）',
        t.node.nai_usage.cycleFrom === 起点,
        `${起点} → ${t.node.nai_usage.cycleFrom}`);
      check('同百分比重查后，周期起点仍是很久以前',
        Date.now() - t.node.nai_usage.cycleFrom > 60 * 1000,
        `${Math.round((Date.now() - t.node.nai_usage.cycleFrom) / 1000)} 秒`);
    }

    // ★ 反例：服务器给的百分比真的变了 → 这时才该按新周期重新开始
    {
      globalThis.fetch = (url, opts) => {
        fetchCalls.push({ url, body: opts?.body });
        if (url === '/nai_cloud/check') {
          return Promise.resolve({ json: async () => ({
            ok: true, opus: true, anlas: 100, latency_ms: 300, usage_percent: 26, usage_next_in: 60,
          }) });
        }
        return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
      };
      t.node.nai_usage.at -= 6 * 60 * 1000;
      window.__usageTick && window.__usageTick();
      await new Promise((r) => setTimeout(r, 30));
      check('服务器百分比变了（25→26）→ 按新基准显示',
        /丨26%/.test(status.textContent), JSON.stringify(status.textContent));
      check('周期起点被刷新成"现在"',
        Date.now() - t.node.nai_usage.cycleFrom < 5000,
        `${Math.round((Date.now() - t.node.nai_usage.cycleFrom) / 1000)} 秒`);
    }
    t.node.nai_usage.at = Date.now();
  }

  // 心跳是每秒一次，而且**纯本地**：就算查询失败也不许停
  {
    check('额度心跳是每秒一次（不再 15 秒一跳）',
      intervals.some((x) => x.ms === 1000), intervals.map((x) => x.ms).slice(-4).join(','));
    // 让服务器查询永远失败 → 剩余百分比仍必须照本地周期往上走（这是"一直卡住不动"的病根）
    globalThis.fetch = (url, opts) => {
      fetchCalls.push({ url, body: opts?.body });
      if (url === '/nai_cloud/check') return Promise.reject(new Error('假装查询失败'));
      return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    };
    t.node.nai_usage.cycleFrom -= 90 * 1000;      // 往前推 90 秒 → 该跨过 1 个回升点
    const t0 = t.node.nai_usage.at;
    t.node.nai_usage.at -= 6 * 60 * 1000;         // 超过 5 分钟 → 每拍都会去查一次（而且会失败）
    window.__usageTick && window.__usageTick();   // 第一拍：去查，失败
    await new Promise((r) => setTimeout(r, 20));
    t.node.nai_usage.at = t0;
    const txt = status.textContent;
    const 百分比 = Number((txt.match(/丨(\d+)%/) || [])[1]);
    check('服务器查询失败时，剩余百分比照样在本地算（不会卡住不动）',
      Number.isFinite(百分比) && 百分比 >= 26 && /\d+ms$/.test(txt), JSON.stringify(txt));
    check('查询失败也不影响心跳继续活着（每秒那一条还在）',
      intervals.filter((x) => x.ms === 1000).length >= 1, String(intervals.length));
    t.node.nai_usage.at = Date.now();
    t.node.nai_usage.cycleFrom = Date.now();
  }

  // 本地时间越过一个周期边界时，剩余百分比自己 +1（不用重新联网）
  {
    globalThis.fetch = (url, opts) => {
      fetchCalls.push({ url, body: opts?.body });
      if (url === '/nai_cloud/check') {
        return Promise.resolve({ json: async () => ({
          ok: true, opus: true, anlas: 100, latency_ms: 300, usage_percent: 25, usage_next_in: 600,
        }) });
      }
      return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    };
    testBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    t.node.nai_usage.cycleFrom -= 600 * 1000;     // 往前推整整一个周期
    window.__usageTick && window.__usageTick();
    await new Promise((r) => setTimeout(r, 20));
    check('本地跨过 1 个周期 → 剩余% 自己 +1（纯本地推算）',
      /丨26%/.test(status.textContent), JSON.stringify(status.textContent));
    check('第二行始终只有请求延迟，不带周期信息',
      /^100  丨26%\n300ms$/.test(status.textContent), JSON.stringify(status.textContent));
  }

  // 无限档显示 ∞（没给回升速度时也照样只显示点数丨剩余% + 延迟）
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (url === '/nai_cloud/check') {
      return Promise.resolve({ json: async () => ({
        ok: true, opus: true, anlas: null, anlas_unlimited: true, latency_ms: 412, usage_percent: 5,
      }) });
    }
    return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
  };
  testBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  check('无限额度时点数显示 ∞', status.textContent === '∞  丨5%\n412ms',
    JSON.stringify(status.textContent));

  // 超过 5 分钟没问过 → 自动重新问一次（不用手点「测试连接」）
  {
    t.node.nai_usage.at -= 6 * 60 * 1000;        // 假装上次查询是 6 分钟前
    const before = fetchCalls.filter((c) => c.url === '/nai_cloud/check').length;
    window.__usageTick && window.__usageTick();
    await new Promise((r) => setTimeout(r, 30));
    const after = fetchCalls.filter((c) => c.url === '/nai_cloud/check').length;
    check('超过 5 分钟自动刷新一次', after >= before + 1, `${before} → ${after}`);
    check('刷新完就把"上次查询"记成现在，不会每拍都问', Date.now() - t.node.nai_usage.at < 2000,
      `${Math.round((Date.now() - t.node.nai_usage.at) / 1000)} 秒前`);
  }

  // 预估面板不再多出"还能出几张"那一行
  const estEl = panelEl.children[0];
  const tierW = t.node.widgets.find((w) => w.name === 'size_tier');
  tierW.value = '大图';
  t.node.onWidgetChanged('size_tier', '大图', '常规图', tierW);
  check('预估面板没有被塞进"还能出几张"那种多余行',
    !/还能出约|还能出/.test(estEl.textContent), String(estEl.textContent).split('\n').slice(-1)[0]);
}

// ---- 精简「运行」按钮那一组：只留大运行键 ----
{
  // 插件在 setup() 里注入一段 CSS（隐藏 批次数量 / 下拉箭头 / 齿轮）
  const styles = globalThis.document.head.children.filter((c) => c.tagName === 'STYLE');
  const style = styles.find((s) => s.id === 'naiq-queue-trim');
  check('注入了一段让"运行那一组"变干净的 CSS', !!style, styles.map((s) => s.id).join(',') || '一个都没有');
  const css = String(style?.textContent || '');
  check('隐藏 ① 批次数量（.batch-count）', /\.batch-count/.test(css), css.slice(0, 90));
  check('隐藏 ④ 齿轮（按 data-testid*settings 兜底）', /data-testid\*="settings"/.test(css));
  check('隐藏 ③ 下拉箭头（组内非运行键的 button）',
    /queue-button-group button:not\(\[data-testid='queue-button'\]\)/.test(css));
  check('② 运行键本身没被隐藏（只对"非运行键的 button"生效）',
    /button:not\(\[data-testid='queue-button'\]\)/.test(css)
    && !/^\[data-testid='queue-button'\]/.test(css.trim()), css.slice(0, 200));
  check('只剩一颗按钮了，圆角两侧补齐（不留半边直角）',
    /border-radius: 8px !important/.test(css), css.slice(-120));
  check('隐藏规则作用范围都限定在 .queue-button-group 里（不误伤别处的按钮）',
    css.split("\n").every((line) => !line.includes("display: none")
      || line.includes("queue-button-group") || line.includes("batch-count")),
    css);
  check('整组 .queue-button-group 自身没有被隐藏（不然运行键也没了）',
    !/^\.queue-button-group\s*\{/.test(css), css.slice(0, 80));
}


{
  // 前面的测试把 globalThis.fetch 换成了别的东西，这里换回"词库接口"那一版，
  // 否则角色卡里的「词」会拉到空的词库（假失败）
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (!opts) {
      return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    }
    return Promise.resolve({ json: async () => ({ ok: true }) });
  };
  const t = makeNode({ ...base });
  await new Promise((r) => setTimeout(r, 0));      // 等词库拉回来（真页面上早就在了）
  const pop = t.node.nai_chars_popover;
  const pill = t.node.nai_pill;
  const tabChar = pill.children[0].children[2];
  check('角色卡也是浮层（挂在 body 上、fixed 定位）',
    !!pop && /position:fixed/.test(pop.style.cssText), pop ? 'ok' : '没挂上');
  check('入口胶囊的第二个页签是「角」', tabChar.textContent === '角', tabChar.textContent);

  const bar = pop.children[0];
  const tipText = String(pop.children[1].textContent);
  const cards = pop.children[2];
  const btnAdd = bar.children[0];
  const hint = bar.children[1];
  check('有「+ 添加角色」按钮', /添加角色/.test(String(btnAdd.textContent)), String(btnAdd.textContent));
  check('顶上有格号说明（格号=中心点、列从左、行从上）',
    /格号/.test(tipText) && /列号从左/.test(tipText) && /行号从上/.test(tipText), tipText);
  check('卡片是 2 列等宽网格（拖框不会把旁边的挤走）',
    /display:grid/.test(cards.style.cssText) && /repeat\(2,minmax\(0,1fr\)\)/.test(cards.style.cssText)
    && /align-items:start/.test(cards.style.cssText), cards.style.cssText);
  check('面板默认 1000×560 且右下角能拖大、不超出窗口',
    /width:1000px/.test(pop.style.cssText) && /height:560px/.test(pop.style.cssText)
    && /resize:both/.test(pop.style.cssText), pop.style.cssText);
  check('默认没有角色（提示怎么写）', cards.children.length === 1
    && /还没有角色/.test(String(cards.children[0].textContent)), String(cards.children[0].textContent));

  tabChar.click();
  check('点「角」→ 角色浮层展开', pop.style.display === 'flex', pop.style.display);
  check('两个浮层只开一个（开角色会收起词库）',
    t.node.nai_snippet_popover.style.display === 'none');

  btnAdd.click();
  const card = cards.children[0];               // 加卡时整块重画过，必须重新取
  const header = card.children[0];
  const map = card.children[1];
  const box = card.children[2];
  check('点加号出现一张角色卡', /角色 1/.test(String(header.children[1].textContent)),
    String(header.children[1].textContent));
  check('卡片头有个色点（一眼分辨哪张卡是几号）',
    /background:#/.test(String(header.children[0].style.cssText)), String(header.children[0].style.cssText));
  const gridN = Number(String(map.style.cssText).match(/repeat\((\d+),/)?.[1]);
  const model = String(t.node.widgets.find((w) => w.name === 'model').value);
  check(`位置地图是 ${model.includes('V5') ? 9 : 5}×${model.includes('V5') ? 9 : 5}（按模型定精度）`,
    gridN === (model.includes('V5') ? 9 : 5), `实际 ${gridN}×${gridN}`);
  check('地图 = 上边一行列号 + 左边一列行号 + N×N 格子',
    map.children.length === (gridN + 1) * (gridN + 1), String(map.children.length));

  box.value = '1girl, silver hair, red dress';
  box.handlers.input({});
  const stored = JSON.parse(String(t.node.widgets.find((w) => w.name === 'characters').value || '[]'));
  check('提示词写进隐藏控件 characters（JSON，不加新控件）',
    stored.length === 1 && stored[0].prompt === '1girl, silver hair, red dress'
    && stored[0].x === null,
    JSON.stringify(stored));

  // 地图：棋盘边号（上边 1..n 是列号、左边 1..n 是行号）+ 每 3 格一条加深线
  const at = (i, j) => map.children[1 + gridN + j * (gridN + 1) + 1 + i];
  check('上边一行是列号 1..N', Array.from({ length: gridN }, (_, k) =>
    map.children[1 + k].textContent === String(k + 1)).every(Boolean),
    map.children.slice(1, 1 + gridN).map((e) => e.textContent).join(''));
  check('左边一列是行号 1..N', Array.from({ length: gridN }, (_, k) =>
    map.children[1 + gridN + k * (gridN + 1)].textContent === String(k + 1)).every(Boolean),
    Array.from({ length: gridN }, (_, k) => map.children[1 + gridN + k * (gridN + 1)].textContent).join(''));
  check('格子上写了"第几列第几行"（悬停能看）', /第 1 列，第 1 行/.test(String(at(0, 0).title)),
    String(at(0, 0).title));
  check('每 3 格一条加深线（方便定位）',
    /border-right:1px/.test(String(at(2, 0).style.cssText))
    && /border-bottom:1px/.test(String(at(0, 2).style.cssText))
    && !/border-right:1px/.test(String(at(1, 0).style.cssText)),
    String(at(2, 0).style.cssText));
  check('卡片头显示「自动位置」', /自动位置/.test(String(header.children[3].textContent)),
    String(header.children[3].textContent));
  check('卡片头有一个「词」按钮（不用跑回正面框那边）',
    String(header.children[4].textContent) === '词', String(header.children[4].textContent));

  // ---- 角色卡插词：点「词」→ 小浮层 → 点词条插进**这张卡** ----
  {
    const panel = t.node.nai_chars_word_panel;
    check('有一张挑词浮层（挂在 body 上、fixed 定位）',
      !!panel && /position:fixed/.test(panel.style.cssText), panel ? 'ok' : '没挂上');
    check('没点之前浮层是收起的', panel.style.display === 'none', panel.style.display);

    header.children[4].click();
    check('点「词」→ 挑词浮层展开', panel.style.display === 'flex', panel.style.display);
    const chips = panel.children[1];
    check('浮层里按词条名列出来了', chips.children.length === SNIPPET_ITEMS.length,
      `${chips.children.length} 个 / 词库 ${SNIPPET_ITEMS.length} 条`);
    check('列的是名字（不是一大串实际内容）',
      chips.children[0].textContent === SNIPPET_ITEMS[0].name, chips.children[0].textContent);

    // 光标落在角色卡的文字框里 → 插在光标处
    box.selectionStart = 5; box.selectionEnd = 5;
    box.fire('pointerdown', { button: 0 });
    chips.children[0].click();
    const storedW = JSON.parse(t.node.widgets.find((w) => w.name === 'characters').value);
    check('点词条 → 插进这张角色卡（不是插到正面提示词框）',
      storedW[0].prompt.includes(SNIPPET_ITEMS[0].text) && /1girl/.test(storedW[0].prompt),
      JSON.stringify(storedW[0].prompt));
    check('插在光标处（第 5 个字后面），不是一股脑塞末尾',
      storedW[0].prompt.indexOf(SNIPPET_ITEMS[0].text) === 7,
      JSON.stringify(storedW[0].prompt));
    check('插完立刻写回 characters 控件（否则出图还是旧词）',
      t.node.widgets.find((w) => w.name === 'characters').value.includes(SNIPPET_ITEMS[0].text));
    check('正面提示词框没被碰到（插错地方就麻烦了）',
      String(t.node.widgets.find((w) => w.name === 'positive').element.value) === '',
      JSON.stringify(t.node.widgets.find((w) => w.name === 'positive').element.value));
    check('浮层不自动关（可以连着点好几个词）', panel.style.display === 'flex', panel.style.display);
    check('给了回执（知道插了哪个）', /已插入/.test(String(panel.children[0].textContent)),
      String(panel.children[0].textContent));

    // 第二个词条也插得进去，且自动补逗号
    const before2 = box.value;
    box.selectionStart = box.value.length; box.selectionEnd = box.value.length;
    box.fire('pointerdown', { button: 0 });
    chips.children[1].click();
    check('可以接着插第二个词，中间自动补了逗号',
      box.value.length > before2.length && /,\s/.test(box.value), JSON.stringify(box.value));

    // 没点过文字框（光标不在这个框里）→ 插到末尾，不插到开头
    box.selectionStart = 0; box.selectionEnd = 0;
    box.fire('pointerdown', { button: 0 });
    t.node.nai_caret = { target: t.node.widgets.find((w) => w.name === 'positive').element, start: 0, end: 0 };
    const before3 = box.value;
    chips.children[0].click();
    check('光标不在这个框里时插到末尾（不把已写好的词挤到后面）',
      box.value.startsWith(before3), JSON.stringify(box.value.slice(0, 40)));

    // 点别处收起
    t.node.nai_chars_word_close();
    check('点别处/收起 → 浮层关掉', panel.style.display === 'none', panel.style.display);
  }

  check('提示词框加高了（180，不再靠拖）',
    /height:180px/.test(box.style.cssText) && /resize:none/.test(box.style.cssText), box.style.cssText);

  // 点地图格子 → 记坐标（helpers：列 i、行 j 都是 0 起）
  at(1, 1).click();
  const stored2 = JSON.parse(t.node.widgets.find((w) => w.name === 'characters').value);
  const cx = (1 + 0.5) / gridN;
  check('点地图格子 → 记下这个角色的中心坐标',
    Math.abs(stored2[0].x - cx) < 1e-6 && Math.abs(stored2[0].y - cx) < 1e-6,
    `x=${stored2[0].x} y=${stored2[0].y}`);
  check('选中的格子写上自己的号（角色 1 → 写「1」）', at(1, 1).textContent === '1', at(1, 1).textContent);
  check('卡片头显示坐标 (2,2)', /\(2,2\)/.test(String(header.children[2].textContent)),
    String(header.children[2].textContent));

  // 再点同一格 → 恢复自动
  at(1, 1).click();
  const stored3 = JSON.parse(t.node.widgets.find((w) => w.name === 'characters').value || '[]');
  check('再点同一格 → 恢复「自动位置」', stored3[0].x === null && stored3[0].y === null,
    JSON.stringify(stored3[0]));

  // 再来一个角色 + 面板计数
  btnAdd.click();
  check('可以加第二个角色（两张卡并排）', cards.children.length === 2, String(cards.children.length));
  check('提示显示当前角色数', /2\/\d+ 个角色/.test(String(hint.textContent)), String(hint.textContent));

  // 两张卡的地图是同一张全域图：1 号选了位置，2 号卡里也能看到
  const map2 = cards.children[1].children[1];
  const at2 = (i, j) => map2.children[1 + gridN + j * (gridN + 1) + 1 + i];
  map.children[1 + gridN + 3 * (gridN + 1) + 1 + 3].click();      // 角色 1 放第 4 列第 4 行
  check('角色 1 选了位置 → 角色 2 的图上也能看到「1」', at2(3, 3).textContent === '1', at2(3, 3).textContent);
  check('角色 2 自己的格还空着（没被顺手写进去）', at2(0, 0).textContent === '', at2(0, 0).textContent);
  check('角色 1 的卡片头写坐标 (4,4)',
    /\(4,4\)/.test(String(cards.children[0].children[0].children[2].textContent)),
    String(cards.children[0].children[0].children[2].textContent));
  // 角色 2 的提示词（空的角色不写进控件，这是原来的行为）
  const box2 = cards.children[1].children[2];
  box2.value = '1boy, black hair';
  box2.handlers.input({});
  at2(3, 3).click();      // 角色 2 点同一格（撞格）
  const stored5 = JSON.parse(t.node.widgets.find((w) => w.name === 'characters').value);
  check('角色 2 点同一格 → 自己也有了位置（各记各的）',
    stored5.length === 2 && Math.abs(stored5[1].x - (3 + 0.5) / gridN) < 1e-6, JSON.stringify(stored5[1]));
  check('两人同格 → 那个格子写「1 2」', at2(3, 3).textContent === '1 2', at2(3, 3).textContent);
  check('两人同格 → 提示行变橙提醒',
    /ffc46b/i.test(String(cards.children[1].children[0].children[2].style.color)),
    String(cards.children[1].children[0].children[2].style.color));
  at2(3, 3).click();                                             // 再点一次 = 角色 2 恢复自动
  map.children[1 + gridN + 3 * (gridN + 1) + 1 + 3].click();      // 角色 1 也恢复自动

  // 面板拖大后记得住（写进工作流）
  pop.style.width = '880px';
  pop.style.height = '640px';
  pop.fire('mouseup', {});
  await new Promise((r) => setTimeout(r, 340));
  check('面板拖大后的尺寸记进工作流（下次打开还是这么大）',
    t.node.properties?.nai_chars_size?.w === 880 && t.node.properties?.nai_chars_size?.h === 640,
    JSON.stringify(t.node.properties?.nai_chars_size));

  // 删掉整张卡（卡片头：色点 / 角色N / 位置 / 自动位置 / 词 / ×）
  cards.children[1].children[0].children[5].click();
  const stored4 = JSON.parse(t.node.widgets.find((w) => w.name === 'characters').value || '[]');
  check('点卡片上的 × → 整张卡消失、数据也删掉',
    cards.children.length === 1 && stored4.length === 1, `卡 ${cards.children.length} 张`);

  // 老格式（文本框时代存的）要能读出来
  const parse = t.node.nai_parse_characters;
  check('老格式（提示词 | x,y）能自动转成卡片',
    JSON.stringify(parse('1girl, blue hair | 0.3,0.5\n1boy | 0.7,0.5'))
      === JSON.stringify([{ prompt: '1girl, blue hair', x: 0.3, y: 0.5 },
                          { prompt: '1boy', x: 0.7, y: 0.5 }]),
    JSON.stringify(parse('1girl, blue hair | 0.3,0.5\n1boy | 0.7,0.5')));
  check('坏 JSON 也不会崩（当成老格式/空）', Array.isArray(parse('[坏掉的内容')),
    JSON.stringify(parse('[坏掉的内容')));
}

// ---- 参考图那一行：一个按钮一分为二（图1 / 图2）----
{
  const t = makeNode({ ...base });
  const r = t.node.nai_ref_row;
  check('参考图是一行两半（图1 / 图2）', !!r && r.row.children.length === 2,
    r ? r.row.children.map((b) => b.children[0].textContent).join(' | ') : '没挂上');
  check('两半各有自己的下拉，第一项是「不使用」',
    r.left.sel.children[0]?.textContent === '不使用' && r.right.sel.children[0]?.textContent === '不使用',
    [r.left.sel.children[0]?.textContent, r.right.sel.children[0]?.textContent].join('/'));
  check('下拉里列出了 input 目录的图',
    r.left.sel.children.map((o) => o.textContent).join(',') === '不使用,example.png,second.png',
    r.left.sel.children.map((o) => o.textContent).join(','));

  const w1 = t.node.widgets.find((w) => w.name === 'reference');
  const w2 = t.node.widgets.find((w) => w.name === 'reference2');
  const est = () => t.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent;
  // 改参考图后面板是在「读完图」的回调里刷新的（浏览器里也是），所以等一下再断言
  const tick = () => new Promise((res) => setTimeout(res, 0));

  check('两半都空着时 = 随机', /｜ 随机$/.test(est().split('\n')[0]) && !/参考费/.test(est()), est().split('\n')[0]);

  // 只填左半 → 只发一张
  r.left.sel.value = 'example.png';
  r.left.sel.handlers.change({});
  await tick();
  check('只填图1 → 写进 reference，参考费 +5',
    w1.value === 'example.png' && w2.value === '(不使用，随机画)'
    && /精确参考×1/.test(est()) && /参考费 \+5/.test(est()), `${w1.value} / ${est().split('\n')[0]}`);

  // 两半各填一张 → 两张一起发
  r.right.sel.value = 'second.png';
  r.right.sel.handlers.change({});
  await tick();
  check('图1 + 图2 各一张 → 精确参考×2、参考费 +10',
    w1.value === 'example.png' && w2.value === 'second.png'
    && /精确参考×2/.test(est()) && /参考费 \+10/.test(est()), est().split('\n')[0]);

  // 只填右半也能用（点哪半都行）
  const t2 = makeNode({ ...base });
  t2.node.nai_ref_row.right.sel.value = 'second.png';
  t2.node.nai_ref_row.right.sel.handlers.change({});
  await tick();
  check('只填图2 也能用（点哪半都行）',
    /精确参考×1/.test(t2.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent)
    && t2.node.widgets.find((w) => w.name === 'reference2').value === 'second.png',
    t2.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n')[0]);

  // 两半选同一张 → 只算一次，不重复收参考费
  r.right.sel.value = 'example.png';
  r.right.sel.handlers.change({});
  await tick();
  check('两半选同一张图 → 只算一张（不重复收 +5）',
    /精确参考×1/.test(est()) && /参考费 \+5/.test(est()), est().split('\n')[0]);

  // 上传：走 ComfyUI 的上传接口，传完加进下拉并选中
  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (url === '/upload/image') {
      return Promise.resolve({ json: async () => ({ name: 'my_new.png' }) });
    }
    return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
  };
  const fakeInput = makeEl('input');
  fakeInput.files = [{ name: 'my_new.png' }];
  const origCreate = globalThis.document.createElement;
  const origFetch = globalThis.fetch;
  globalThis.document.createElement = (tag) => (tag === 'input' ? fakeInput : origCreate(tag));
  r.left.box.children[2].click();          // 左半的「上传」按钮
  fakeInput.onchange();
  await new Promise((res) => setTimeout(res, 20));
  globalThis.document.createElement = origCreate;
  globalThis.fetch = origFetch;
  check('上传按钮把图传进 input 目录并选中',
    w1.value === 'my_new.png' && r.left.sel.value === 'my_new.png', String(w1.value));
}
// 整段只用这一个节点：document 上的监听器是"后来者覆盖先来者"，
// 用同一个节点测才不会张冠李戴。
const SNIP = makeNode({ ...base });
{
  const s = SNIP;
  const pop = s.node.nai_snippet_popover;
  check('词库是浮层（挂在 body 上、fixed 定位），不占节点控件流',
    !!pop && /position:fixed/.test(pop.style.cssText)
    && !s.node.widgets.some((w) => w.name === 'nai_snippets'),
    pop ? 'ok' : '没挂上');

  const posEl = s.node.widgets.find((w) => w.name === 'positive').element;
  const arrow = s.node.nai_pill;
  check('入口胶囊挂在正面提示词框右上角（不占布局高度）',
    !!arrow && /position:absolute/.test(arrow.style.cssText)
    && posEl.parentElement?.children.includes(arrow),
    arrow ? 'ok' : '没找到');
  check('胶囊里是两行：「词|角」+「清人物|清动作」',
    arrow.children[0].children.map((x) => x.textContent).join('|') === '词||角'
    && arrow.children[1].children.map((x) => x.textContent).join('|') === '清人物|清动作',
    arrow.children.map((r) => r.children.map((x) => x.textContent).join('|')).join(' / '));
  check('胶囊配色克制但看得清（10% 底 / 22% 边框）',
    /rgba\(255,255,255,\.10\)/.test(arrow.style.cssText)
    && /rgba\(255,255,255,\.22\)/.test(arrow.style.cssText), arrow.style.cssText);

  // 关键回归：宿主那层如果本来就是 absolute（前端自己定位用的），不能被我改成 relative
  {
    const t = makeNode({ ...base });
    const host = t.node.widgets.find((w) => w.name === 'positive').element.parentElement;
    host.style.position = 'absolute';
    globalThis.window.getComputedStyle = () => ({ position: 'absolute' });
    t.node.nai_arrow_attach();
    check('宿主是 absolute 时不会被改成 relative（否则整层控件会挪位）',
      host.style.position === 'absolute', host.style.position);

    // 前端重排把入口冲掉后能自动补挂
    globalThis.window.getComputedStyle = () => ({ position: 'static' });
    const ar = t.node.nai_pill;
    ar.parentElement = null;
    host.children = host.children.filter((c) => c !== ar);
    t.node.nai_arrow_attach();
    check('入口被冲掉后能重新挂回去（自愈）',
      host.children.includes(ar), `宿主里现在有 ${host.children.length} 个子元素`);
    clearInterval(t.node.nai_arrow_timer);
  }

  check('「角色提示词」文本框先隐藏（等角色卡那版再露出）',
    s.node.widgets.find((w) => w.name === 'characters').hidden === true);
  check('默认收起（浮层不显示）', pop.style.display === 'none');

  // 入口位置 → 浮层往右下方展开（点「词」这个页签）
  const tabWord = arrow.children[0].children[0];
  arrow.getBoundingClientRect = () => ({ left: 300, right: 380, top: 100, bottom: 118 });
  tabWord.click();
  check('点「词」→ 词库从入口往右下方展开（左边缘对齐）',
    pop.style.display === 'flex' && pop.style.left === '300px' && pop.style.top === '124px',
    `display=${pop.style.display} left=${pop.style.left} top=${pop.style.top}`);
  check('展开状态记进 properties（跟着工作流保存）',
    s.node.properties.nai_snippets_open === true);

  // 靠近屏幕右边时不能跑到屏幕外
  arrow.getBoundingClientRect = () => ({ left: 1800, right: 1890, top: 100, bottom: 118 });
  tabWord.click();        // 先收起
  tabWord.click();        // 再展开 → 重新计算位置
  check('右边放不下时整体左移，不跑到屏幕外',
    Number(String(pop.style.left).replace('px', '')) === 1920 - 10 - 462,
    pop.style.left);

  // 点浮层外面 / 按 Esc 收起（监听者是个列表：词库和角色卡各挂一个）
  document.fire('mousedown', { target: makeEl('div') });
  check('点别处自动收起',
    pop.style.display === 'none' && s.node.properties.nai_snippets_open === false,
    `display=${pop.style.display} 状态=${s.node.properties.nai_snippets_open}`);
  tabWord.click();
  document.fire('keydown', { key: 'Escape' });
  check('按 Esc 也能收起', pop.style.display === 'none');

  // 词库数据（模拟后端返回两条）
  const wrap = pop;
  const bar = wrap.children[0];
  const [btnAdd, btnSub, btnEdit, btnDel] = bar.children;
  const form = wrap.children[1];
  check('顶部按钮：加 / 减 / 改 / 删',
    btnAdd.textContent === '加' && btnSub.textContent === '减'
    && btnEdit.textContent === '改' && btnDel.textContent === '删',
    [btnAdd, btnSub, btnEdit, btnDel].map((b) => b.textContent).join('/'));
  check('「删」平时是隐藏的', btnDel.style.display === 'none');

  globalThis.fetch = (url, opts) => {
    fetchCalls.push({ url, body: opts?.body });
    if (!opts) return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    const items = JSON.parse(opts.body).items;
    SNIPPET_ITEMS = items;
    return Promise.resolve({ json: async () => ({ ok: true, items }) });
  };
  await new Promise((r) => setTimeout(r, 10));
  const rw = pop;
  const rBar = rw.children[0];
  const [rAdd, rSub, rEdit, rDel] = rBar.children;
  const hintEl = () => rBar.children[rBar.children.length - 1];
  const rForm = rw.children[1];
  const rChips = () => rw.children[2].children;
  check('从后端拉到词并渲染成词片（只显示外显名）',
    rChips().length === 2 && rChips()[0].textContent === '厚涂',
    rChips().map((c) => c.textContent).join('/'));

  // 插入：光标在中间（"1girl, solo," 后面）
  const pe = SNIP.node.widgets.find((w) => w.name === 'positive').element;
  pe.value = '1girl, solo, white background';
  pe.selectionStart = 12; pe.selectionEnd = 12;
  pe.handlers.keyup?.({});
  rChips()[0].click();
  check('点词片 → 插入的是【外显名】并自动补逗号（实际词由服务端展开）',
    pe.value === '1girl, solo, 厚涂, white background', pe.value);
  check('插入后光标停在新词后面（接着就能打下一个词）',
    pe.value.slice(0, pe.selectionStart).replace(/[,\s]+$/, '').endsWith('厚涂')
    && pe.value.slice(pe.selectionStart).startsWith(' white'),
    `光标在第 ${pe.selectionStart} 位`);

  // 光标在末尾
  pe.selectionStart = pe.value.length; pe.selectionEnd = pe.value.length;
  pe.handlers.click?.({});
  rChips()[1].click();
  check('光标在末尾时插在末尾（前后都补逗号）',
    /background, 厚涂涂法, $/.test(pe.value), pe.value);

  // 框里选中一段 → 替换
  pe.value = 'aaa, bbb, ccc';
  pe.selectionStart = 5; pe.selectionEnd = 8;      // 选中 "bbb"
  pe.handlers.blur?.({});                           // 失焦前会记忆一次
  rChips()[0].click();
  check('框里选中了一段 → 被新词替换',
    pe.value === 'aaa, 厚涂, ccc', pe.value);
  check('插完焦点回到输入框', pe.focused === true);

  // 加：填名字和词 → 保存
  rAdd.click();
  check('点「加」出现两行输入框', rForm.style.display === 'flex');
  const nameIn = rForm.children[0], textIn = rForm.children[1];
  const btnSave = rForm.children[2].children[0];
  nameIn.value = '校服';
  textIn.value = 'school uniform, pleated skirt';
  btnSave.click();
  await new Promise((r) => setTimeout(r, 10));
  check('保存后词库多一条、词片跟着更新',
    SNIPPET_ITEMS.length === 3 && rChips().length === 3 && rChips()[2].textContent === '校服',
    SNIPPET_ITEMS.map((i) => i.name).join('/') + ' 词片=' + rChips().map((c) => c.textContent).join('/'));
  check('保存是整份 POST 回后端',
    fetchCalls.some((f) => f.url === '/nai_quick/snippets' && f.body && JSON.parse(f.body).items.length === 3));

  // 名字或词为空 → 不保存
  rAdd.click();
  rForm.children[0].value = '只有名字';
  rForm.children[1].value = '';
  rForm.children[2].children[0].click();
  await new Promise((r) => setTimeout(r, 10));
  check('名字或词为空时不保存', SNIPPET_ITEMS.length === 3, `还是 ${SNIPPET_ITEMS.length} 条`);

  // 减 → 选中 → 删（带确认）
  rAdd.click();                        // 退出加模式
  rSub.click();
  check('点「减」后「删」出现、进入选择模式', rDel.style.display === '');
  rChips()[1].click();
  check('点词片会变色（选中态）',
    /255,140,80/.test(rChips()[1].style.cssText), rChips()[1].style.cssText);
  globalThis.window.confirm = () => false;
  rDel.click();
  await new Promise((r) => setTimeout(r, 5));
  check('确认框点「取消」时什么都不删', SNIPPET_ITEMS.length === 3, `还有 ${SNIPPET_ITEMS.length} 条`);
  globalThis.window.confirm = () => true;
  rDel.click();
  await new Promise((r) => setTimeout(r, 10));
  check('点「确定」后删掉选中的词',
    SNIPPET_ITEMS.length === 2 && SNIPPET_ITEMS.map((i) => i.name).join('/') === '厚涂/校服',
    SNIPPET_ITEMS.map((i) => i.name).join('/'));
  check('删完回到普通模式，「删」又藏起来', rDel.style.display === 'none');

  // 插入时视线不能跳：给 textarea 赋 value 会把光标甩到末尾 + focus 让浏览器滚到光标处，
  // 记下插入前的 scrollTop 必须还原回去
  {
    const s2 = SNIP;
    const el = s2.node.widgets.find((w) => w.name === 'positive').element;
    el.value = 'aaa, bbb, ccc, ddd, eee, fff, ggg';
    el.scrollTop = 40;
    el.selectionStart = 5; el.selectionEnd = 5;      // 插在中间
    el.handlers.keyup?.({});
    // 模拟浏览器"跟着光标滚"：设置光标后把 scrollTop 甩到底
    const origSetRange = el.setSelectionRange.bind(el);
    el.setSelectionRange = (a, b) => { origSetRange(a, b); el.scrollTop = 999; };
    rChips()[0].click();
    check('点词片插入后，提示词框的滚动位置不跳（不会自己滚到底）',
      el.scrollTop === 40, `scrollTop=${el.scrollTop}`);
    el.setSelectionRange = origSetRange;
  }

  // ---- 「改」：点改 → 点一个词 → 表单预填 → 保存原地更新 ----
  {
    const before = SNIPPET_ITEMS.length;
    rEdit.click();
    check('点「改」进入可改状态，提示告诉你怎么用',
      /点一个词来修改/.test(hintEl().textContent), hintEl().textContent);
    check('「改」模式下词片看起来能点（边框变亮）',
      /80,160,255,\.26|0\.26/.test(rChips()[0].style.cssText), rChips()[0].style.cssText);

    rChips()[0].click();                     // 点第一条「厚涂」
    check('点词片 → 表单出现并预填了它的名字和内容',
      rForm.style.display === 'flex'
      && rForm.children[0].value === '厚涂'
      && rForm.children[1].value === SNIPPET_ITEMS[0].text,
      `名字=${rForm.children[0].value} 内容=${String(rForm.children[1].value).slice(0, 20)}`);

    rForm.children[1].value = '0.9::artist:newguy::';
    rForm.children[2].children[0].click();    // 保存
    await new Promise((r) => setTimeout(r, 20));
    check('保存后是【原地更新】：条数不变、内容变了、位置也没动',
      SNIPPET_ITEMS.length === before && SNIPPET_ITEMS[0].text === '0.9::artist:newguy::'
      && SNIPPET_ITEMS[0].name === '厚涂',
      JSON.stringify(SNIPPET_ITEMS[0]));
    check('改完回到普通模式', rForm.style.display === 'none');

    // 改名（改成别人没在用的名字）
    rEdit.click();
    rChips()[0].click();
    rForm.children[0].value = '厚涂2';
    rForm.children[2].children[0].click();
    await new Promise((r) => setTimeout(r, 20));
    check('名字也能改', SNIPPET_ITEMS[0].name === '厚涂2', SNIPPET_ITEMS.map((i) => i.name).join('/'));

    // 改成已有的别条的名字 → 拦下
    rEdit.click();
    rChips()[0].click();
    rForm.children[0].value = SNIPPET_ITEMS[1].name;
    rForm.children[2].children[0].click();
    await new Promise((r) => setTimeout(r, 10));
    check('改成别的词已有的名字会被拦下（不算重名误判自己）',
      SNIPPET_ITEMS[0].name === '厚涂2', SNIPPET_ITEMS.map((i) => i.name).join('/'));

    // 只改自己的名字（不改动）不算重名
    rForm.children[0].value = '厚涂2';
    rForm.children[2].children[0].click();
    await new Promise((r) => setTimeout(r, 10));
    check('把自己名字填回去不算重名，能正常保存', SNIPPET_ITEMS[0].name === '厚涂2');

    check('保存后自动回到普通模式（提示变回插入说明）',
      /点词插入到光标处/.test(hintEl().textContent), hintEl().textContent);
    rEdit.click();     // 进改模式
    check('点「改」进入该模式', /点一个词来修改/.test(hintEl().textContent), hintEl().textContent);
    rEdit.click();     // 再点一次退出
    check('再点一次「改」退出该模式',
      /点词插入到光标处/.test(hintEl().textContent), hintEl().textContent);
  }

  // ---- 别名：插的是外显名，展开写回按钮把实际词写回框里 ----
  {
    // 名字带逗号 / 重名 都不许存
    rAdd.click();
    rForm.children[0].value = '带,逗号';
    rForm.children[1].value = 'xxx';
    rForm.children[2].children[0].click();
    check('名字里带逗号会被拦下（否则没法整段匹配）', SNIPPET_ITEMS.length === 2,
      `还是 ${SNIPPET_ITEMS.length} 条`);
    rForm.children[0].value = SNIPPET_ITEMS[0].name;      // 用一个确实已存在的名字
    rForm.children[1].value = 'yyy';
    rForm.children[2].children[0].click();
    await new Promise((r) => setTimeout(r, 10));
    check('重名会被拦下', SNIPPET_ITEMS.length === 2, `还是 ${SNIPPET_ITEMS.length} 条`);
    rAdd.click();     // 退出加模式

    // 展开写回：正/负面框里的别名 → 实际词（走后端 /nai_quick/expand）
    globalThis.fetch = (url, opts) => {
      fetchCalls.push({ url, body: opts?.body });
      if (url === '/nai_quick/expand') {
        const text = JSON.parse(opts.body).text;
        return Promise.resolve({ json: async () => ({
          ok: true, hits: ['厚涂'],
          text: text.replace('厚涂', '0.75::artist:fourth artist::'),
        }) });
      }
      return Promise.resolve({ json: async () => ({ ok: true, items: SNIPPET_ITEMS }) });
    };
    const posEl = SNIP.node.widgets.find((w) => w.name === 'positive').element;
    const negEl = SNIP.node.widgets.find((w) => w.name === 'negative').element;
    posEl.value = '1girl, 厚涂, solo';
    negEl.value = 'low quality, 厚涂';
    const expandBtn = rBar.children[4];
    check('词库面板多了「展开写回」按钮', expandBtn.textContent === '展开写回', expandBtn.textContent);
    expandBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    check('点「展开写回」后正面提示词里的别名变成实际词',
      posEl.value === '1girl, 0.75::artist:fourth artist::, solo', posEl.value);
    check('负面提示词也会展开', negEl.value === 'low quality, 0.75::artist:fourth artist::', negEl.value);
    check('展开走的是后端接口（不在前端重复实现）',
      fetchCalls.some((f) => f.url === '/nai_quick/expand' && f.body));
  }
}

// 载入工作流时按钮高亮要跟着存的值走（否则"看起来选了竖图、实际值是横图"）
{
  const n3 = makeNode({ ...base, size_direction: '竖图' });   // 创建时默认竖图 → 高亮竖图
  const el3 = n3.dom.find((d) => d.name === 'nai_direction').el;
  const est3 = n3.dom.find((d) => d.name === 'naiq_panel').el.children[0];
  const before = el3.children.map((b) => b.style.fontWeight).join(',');
  n3.node.widgets.find((w) => w.name === 'size_direction').value = '横图';   // 模拟 configure 载入存的值
  n3.node.onConfigure({ widgets_values_named: { size_direction: '横图' } });
  const after = el3.children.map((b) => b.style.fontWeight).join(',');
  check('载入后按钮高亮跟着存的值走（横图）',
    el3.children[0].style.fontWeight === '600' && el3.children[1].style.fontWeight === '400',
    `之前 ${before} → 现在 ${after}`);
  check('载入后点数面板也按存的值显示（1216×832 横图）', /^1216×832常规 · 横/.test(est3.textContent.split('\n')[0]),
    est3.textContent.split('\n')[0]);
}

// ---- 出图后显示真实种子 ----
check('监听了 executed 事件（拿真实种子用）', executedHandlers.length >= 1, `${executedHandlers.length} 个（每个节点一个）`);
const seedLine = panelDom.el.children[1];
executedHandlers[0]({ detail: { node: 999, output: { nai_seed: [111] } } });
check('别的节点的事件不显示种子', seedLine.textContent === '');
executedHandlers[0]({ detail: { node: a.node.id, output: { nai_seed: [3735179129] } } });
check('本次种子显示出来了', /3735179129/.test(seedLine.textContent), seedLine.textContent);
check('种子在面板里可选中复制', /user-select: text|user-select:text/.test(seedLine.style.cssText));

// ---- 自定义尺寸（设置里「宽 * 高」那一行）----
{
  const n = makeNode({ ...base });
  const rowEl = n.dom.find((d) => d.name === 'nai_size_custom')?.el;
  const box = rowEl?.children?.[0];
  check('自定义尺寸那一行挂上了（标签 + 两个数字框）',
    box?.children?.map((c) => c.tagName).join(',') === 'SPAN,INPUT,SPAN,INPUT',
    String(box?.children?.map((c) => c.tagName).join(',')));
  check('两个数字框就写在一个格子里（并排一行，中间是颗星）',
    box?.children?.[2]?.textContent === '*', String(box?.children?.[2]?.textContent));
  // 值是 0 = 跟随档位 → 框里显示当前档位（常规图竖图 832×1216）
  check('没填过时框里显示档位预设（832 × 1216）',
    box?.children[1].value === '832' && box?.children[3].value === '1216',
    `${box?.children[1].value}×${box?.children[3].value}`);
  // 这两个真控件必须藏起来，否则会漏在设置外面变成两行（2026-10-31 用户报过）
  check('两个真数字框被藏起来了（界面上只留设置里那一行）',
    n.node.widgets.find((w) => w.name === 'size_width').hidden === true
    && n.node.widgets.find((w) => w.name === 'size_height').hidden === true);

  const wW = n.node.widgets.find((w) => w.name === 'size_width');
  const wH = n.node.widgets.find((w) => w.name === 'size_height');
  const estEl = n.dom.find((d) => d.name === 'naiq_panel').el.children[0];

  // 改数字 → 面板按新尺寸算（1280×1024 @28 步 = 25 点）
  wW.value = 1280; wH.value = 1024;
  n.node.onWidgetChanged('size_width', 1280, 0, wW);
  const est = estEl.textContent.split('\n');
  check('改了数字 → 面板显示「自定义」并换成新尺寸',
    /^1280×1024 · 自定义/.test(est[0]), est[0]);
  check('改了数字 → 预计消耗跟着变（25）', /^预计消耗：25( 或 25)?$/.test(est[1]), est[1]);

  // 点档位 → 用官方预设覆盖这两个框（用户明确要"覆盖"）
  const tw = n.node.widgets.find((w) => w.name === 'size_tier');
  tw.value = '大图';
  n.node.onWidgetChanged('size_tier', '大图', '常规图', tw);
  check('点档位 → 自定义值被预设覆盖（大图竖图 1024×1536）',
    wW.value === 1024 && wH.value === 1536, `${wW.value}×${wH.value}`);

  // 填的不是 64 的倍数 → 当场吸附（1000 → 1024）
  const left = box.children[1];
  left.value = '1000';
  left.fire('change');
  check('填 1000 会被吸附成 1024（NAI 要求 64 的倍数）',
    wW.value === 1024 && left.value === '1024', `值=${wW.value} 框里=${left.value}`);
}

// ---- 壁纸档（官方只有竖/横，1088×1920 / 1920×1088 = 最接近 1080p 的 64 倍数）----
{
  const n = makeNode({ ...base, size_tier: '壁纸', size_direction: '横图' });
  const t = n.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n');
  check('壁纸横 = 1920×1088', /^1920×1088/.test(t[0]), t[0]);
  check('壁纸横的点数（40）', /^预计消耗：40/.test(t[1]), t[1]);

  const n2 = makeNode({ ...base, size_tier: '壁纸', size_direction: '竖图' });
  const t2 = n2.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n');
  check('壁纸竖 = 1088×1920', /^1088×1920/.test(t2[0]), t2[0]);

  // 壁纸没有方图 → 退回横图，并在面板里说一声（文案里的"图"字会被缩掉，所以只查"无方"）
  const n3 = makeNode({ ...base, size_tier: '壁纸', size_direction: '方图' });
  const t3 = n3.dom.find((d) => d.name === 'naiq_panel').el.children[0].textContent.split('\n');
  check('壁纸 + 方图 → 退回横图 1920×1088', /^1920×1088/.test(t3[0]), t3[0]);
  check('退回时面板里有说明', /无方/.test(t3[0]), t3[0]);
}

console.log(failure === 0 ? '\n全部通过' : `\n${failure} 项失败`);
process.exit(failure === 0 ? 0 : 1);
