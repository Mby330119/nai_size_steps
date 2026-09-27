// NAI 快捷出图 节点前端：中文标签 + 实时 Anlas 预估 + 测试连接（查订阅档位和余额）
// 预估公式与官方 anlas.py 完全一致（逆向自 NovelAI 官方前端，属估算，实际以后端扣费为准）
// 这里不能用 import：文件在 /extensions/nai_size_steps/js/ 下（两层深），
// import "../../scripts/app.js" 会解析成 /extensions/scripts/app.js（404），
// 模块直接加载失败、整个脚本静默失效。所以直接取前端挂在 window 上的 app。
const app = window.comfyAPI?.app?.app ?? window.app;

const NODE_NAME = "NAIQuick";
const SAVE_NODE_NAME = "NAISaveImage";
const VERSION = "v39-精简运行键那一组（只留大运行键）";

// ---- 「关于」页的文字 ----
// 写给**第一次用的人**看的：陈述功能、不寒暄、不用"你"。
// 正文全部集中在这里 —— 以后改说明只改这些字符串，不用碰任何逻辑。
const ABOUT_AUTHOR = "明白羽3301";
const ABOUT_INTRO = "NovelAI 云端出图节点，接入 ComfyUI 工作流。";
const ABOUT_SECTIONS = [
  ["开始使用", [
    "1. 在「令牌」填入 NovelAI 的 Persistent API Token（pst- 开头）；",
    "   国内网络通常还需填写「代理」。",
    "2. 在正面提示词框写入提示词。",
    "3. 点方向按钮（横图 / 竖图 / 方图）选择画幅，或使用尺寸档位。",
    "4. 点 ComfyUI 的「队列」执行，图片保存到 output\\NAI。",
    "需将「图片（NAI 原样保存）」节点接在出图节点之后：",
    "它按官方原始数据写出 PNG，保留 alpha 通道中的隐写信息与签名。",
  ]],
  ["提示词结构", [
    "建议分为三块，块与块之间以空行分隔：",
    "    人物名",
    "    0.75::artist:xxx::, …",
    "    1girl, 动作与场景",
    "人物块与画师块相对固定；换人、换场景时使用下方两个按钮。",
  ]],
  ["换人 · 换场景", [
    "清人物    清除第一个画师词之前的内容，并在开头保留空行，",
    "          粘贴新人物名即可。",
    "清动作    清除画师词之后的场景内容，光标停留在原位置，",
    "          粘贴新场景即可。",
    "两者均可用 Ctrl+Z 撤回。",
  ]],
  ["角色卡", [
    "用于多角色出图。每个角色一张卡，各自填写提示词，互不影响。",
    "「位置」用于指定该角色在画面中的中心点：地图上边一行为列号，",
    "左边一列为行号；两名角色位于同一格时，格内同时显示编号。",
    "卡片上的「词」可将词库内容插入当前卡片。",
    "人数标签（如 2girls）写在正面提示词中。",
    "位置精度：V4.5 为 5×5，V5 为 9×9。人数上限 V4.5 六个、V5 二十二个。",
  ]],
  ["快捷词库", [
    "常用词条可保存复用。支持别名：填写别名时按词条内容发出，",
    "填写 \"别名\"（带引号）时按字面发出。",
  ]],
  ["参考图", [
    "参考图用于照参考图重新绘制，仅 V4.5 可用。",
    "图1、图2 可各选一张，只填一张亦可；两张会混合作用。",
    "每张按官方规则计费，出图前可在预估中看到。",
  ]],
  ["消耗与余额", [
    "生成前预估 Anlas 消耗；余额不足时取消生成，不扣费。",
    "Opus 订阅在 ≤1024×1024 且 ≤28 步时免费，其余按官方计费。",
    "底部面板两行：点数 丨 剩余额度百分比，延迟 丨 距下次回升的时间。",
    "悬停该面板可查看接口原始数值。",
  ]],
  ["界面操作", [
    "· 提示词高度：拖动右下角，或拖动框右侧中点的横条。",
    "· 提示词框右上角：词（词库）、角（角色卡）、清人物、清动作。",
    "· 底部：预估消耗、测试连接 / 查余额、关于。",
    "· CFG 按模型自动取官方默认值；步数默认 28；种子填 0 表示随机。",
  ]],
];


// 排障开关：打开后额度心跳每 10 秒往 ComfyUI 日志写一行（版本号、本地推算、面板全文）。
// 用户按 F12 看不到控制台（F12 被别的程序占了），所以走服务器日志这条路。
// 查完把这里改回 false 即可，不影响任何功能。
const USAGE_DEBUG = true;

// 往 ComfyUI 日志写一行（复用"已加载"那条路由，它只写日志、不动数据）
function _log(msg) {
  try {
    fetch("/nai_quick/loaded", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ version: `诊断→${msg}` }),
    }).catch(() => {});
  } catch (e) { /* 忽略 */ }
  try { console.log(msg); } catch (e) { /* 忽略 */ }
}

// 给服务器留个回执：控制台出现这行 = 浏览器这边确实跑到新版脚本了
fetch("/nai_quick/loaded", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ version: VERSION }),
}).catch(() => {});

// 字段名 → 中文标签。主来源是 Python 那边的 display_name，
// 这里只是老前端不认 display_name 时的兜底（两边文本保持一致）。
const LABELS = {
  token: "NovelAI 令牌（pst- 开头）",
  proxy: "代理地址",
  model: "模型",
  positive: "正面提示词",
  negative: "负面提示词",
  size_tier: "尺寸档位",
  size_direction: "画面方向",
  follow_reference: "尺寸跟随参考图比例",
  steps: "步数",
  reference: "参考图（上传=精确参考）",
  reference2: "参考图2（可选）",
  ref_strength: "参考强度（1 = 满）",
  seed: "种子（0 = 每次随机）",
  ref_type: "参考类型（角色/风格）",
  ref_fidelity: "保真度（1 = 尽量还原）",
  characters: "角色提示词（分角色）",
};

// 尺寸：档位（下拉）× 方向（三个按钮）→ 官方预设分辨率
const SIZE_PRESETS = {
  "常规图": { "竖图": [832, 1216], "横图": [1216, 832], "方图": [1024, 1024] },
  "大图": { "竖图": [1024, 1536], "横图": [1536, 1024], "方图": [1472, 1472] },
};
const DIRECTIONS = ["横图", "竖图", "方图"];
const NO_REFERENCE = "(不使用，随机画)";
const REF_NONE = NO_REFERENCE;          // 参考图下拉里的"不使用"那一项
const REF_ROW_H = 24;                   // 「参考图1 | 参考图2」那一行的可见高度

const wv = (node, name) => node.widgets?.find((w) => w.name === name);
const num = (node, name, dft) => {
  const w = wv(node, name);
  const v = w ? Number(w.value) : NaN;
  return Number.isFinite(v) ? v : dft;
};
const sv = (node, name, dft) => {
  const w = wv(node, name);
  return w && w.value !== undefined && w.value !== null ? String(w.value) : dft;
};
const bv = (node, name, dft) => {
  const w = wv(node, name);
  return w ? !!w.value : dft;
};

// 正/负面提示词框：默认只有 50px 高，而且前端 CSS 写了 resize:none、高度又写死在布局里。
// 这里把高度接管过来（options.getMinHeight/getMaxHeight），并放开右下角拖动改大小。
//
// ⚠️ 关键：前端的 GraphView.updateWidgets 算 DOM 控件尺寸时，是
//     r.size = [width - margin*2, computedHeight - margin*2]
//   （margin 来自 BaseWidget.margin = 15），位置也要 +margin。
//   所以「布局格子高度」必须比「肉眼看到的高度」多 30，否则元素会被挤扁
//   （按钮行剩 2px 点不动、间隔变负数不显示、文本框每次载入自动矮 30）。
const DOM_MARGIN = 15;
const slotOf = (h) => h + DOM_MARGIN * 2;

const RESIZABLE_BOXES = ["positive", "negative", "characters"];
const BOX_DEFAULT_H = 130;
// 下限只防止"收到看不见"，不拦用户故意收小
// （很多人负面提示词基本不动，就把它收到最小，这个偏好要跟着工作流存下来）
const BOX_MIN_H = 28;
// 上限：320px ≈ 26 行（框内约 71 字符/行、12px/行）。
// 这个数是从真实用图数据里挑的：他 477 张出图的提示词，90% 分位正好 26 行 ≈ 318px，
// 再长的（2000 字符那种）在框里滚就行，不必把框撑到 900px 去。
const BOX_MAX_H = 320;

// 鼠标滚轮在提示词框里滚 → 只滚这个框，画布不要跟着缩放/平移。
// 前端的画布滚轮是挂在画布容器上的【冒泡】监听（还会 preventDefault，
// 所以框里反而滚不动、画布却缩放了）。在文本框上以 capture 阶段截住即可。
function lockWheelToBox(el) {
  if (!el || el.nai_wheel_locked) return;
  el.nai_wheel_locked = true;
  el.style.overflowY = "auto";          // 内容超出时框内自己滚
  el.addEventListener("wheel", (ev) => {
    ev.stopPropagation();               // 不 preventDefault：让文本框按原生方式滚
  }, { capture: true, passive: false });
  // 中键按住拖拽会触发画布的平移，在框上也拦掉（左键不影响选字）
  el.addEventListener("pointerdown", (ev) => {
    if (ev?.button === 1) ev.stopPropagation();
  }, { capture: true });
}

function makeBoxResizable(node, name) {
  const w = wv(node, name);
  const el = w?.element;
  if (!w || !el || el.tagName?.toLowerCase() !== "textarea" || w.nai_resizable) return;
  w.nai_resizable = true;
  lockWheelToBox(el);

  // 存进 node.properties → 跟着工作流一起保存，下次打开还是这个高度
  // （故意收小也照样保留：48 这种就是用户自己拖出来的，不是坏值）
  // 读的时候顺手夹到 [BOX_MIN_H, BOX_MAX_H]：老工作流里可能存着超高的值
  const key = `nai_box_h_${name}`;
  const readH = () => {
    const saved = Number(node.properties?.[key]);
    // 比下限还小 = 坏值（不是"用户故意收小"），回落到默认高度
    if (!Number.isFinite(saved) || saved < BOX_MIN_H) return BOX_DEFAULT_H;
    return Math.min(BOX_MAX_H, Math.round(saved));   // 超过上限的老值夹到 320
  };

  w.options = w.options || {};
  w.options.getMinHeight = () => slotOf(readH());   // 格子 = 可见高度 + 两边 margin
  w.options.getMaxHeight = () => slotOf(readH());   // 上下都钉住，省得被拉伸

  // 高度定下来后同步进工作流（只有右下角拖拽能改它，所以不用再猜"是不是用户在拖"）
  const applyH = (h) => {
    const v = Math.max(BOX_MIN_H, Math.min(BOX_MAX_H, Math.round(h)));
    node.properties = node.properties || {};
    node.properties[key] = v;
    return v;
  };

  el.style.resize = "vertical";     // 右下角原生拖拽（恢复）：一眼能看见，按住就能拉
  el.style.minHeight = `${BOX_MIN_H}px`;
  el.style.maxHeight = `${BOX_MAX_H}px`;   // 拖也拖不过这个高度

  /* 右下角原生拖拽 + 右边框那颗小横条，两个入口都能改高度。

     以前这个功能会"框自己往上滚"：老代码用 ResizeObserver 读元素高度，只要"用户按下过"
     就写进工作流并改节点高度 —— 而框内滚动、内容变化也会让 offsetHeight 变，于是记录的高度
     一格一格往上爬。现在改成**按指针位移算**，两道闸门：
       ① 只有"按在右下角小三角上"（grip）才算你在改高度；
       ② 高度 = 按下那一刻的框高 + 指针竖直位移，跟"中途布局抖了多少"完全无关，
          而且位移不足 2px 不写。这样滚动、重排、内容变高都不可能被记成改高度。
     另外不写内联 height：高度由格子决定，框始终 100% 跟着格子，就不会盖住下面的面板。 */
  const HANDLE_HIT = 15;            // 右下角多大一块算"小三角"
  let grip = null;                  // {y, h, target}
  const overGrip = (ev) => {
    const w = el.clientWidth || 0, h = el.clientHeight || 0;
    const x = ev?.offsetX ?? -1, y = ev?.offsetY ?? -1;
    return w > 0 && h > 0 && x >= w - HANDLE_HIT && y >= h - HANDLE_HIT;
  };
  el.addEventListener("pointerdown", (ev) => {
    if ((ev?.button ?? 0) !== 0 || !overGrip(ev)) return;
    const h = Math.max(BOX_MIN_H, Math.min(BOX_MAX_H, Math.round(el.offsetHeight || readH())));
    grip = { y: Number(ev.clientY) || 0, h, target: h, nowY: Number(ev.clientY) || 0 };
    last = h;
  });
  const stopGrip = () => { grip = null; };
  for (const t of ["mouseup", "pointerup", "pointercancel"]) {
    window.addEventListener(t, stopGrip);
    el.addEventListener(t, stopGrip);
  }
  window.addEventListener("blur", stopGrip);

  /* 改高度改成抓「框右边框中点那颗小横条」（悬停才显形）。
     为什么搬出框外：以前无论怎么判（框内按下就算拖 / 只有右下角 18px 三角算拖），
     判定的那块区域都长在文本框里面 —— 你拖选文字时从那儿起手，就会碰到它。
     现在框内按下**只可能是选字**，物理上不可能改高度；手柄在框边框上，专门用来拖。

     手柄的 offsetTop 用的是文本框自己的坐标系（不是画布缩放后的坐标），
     所以只额外补上"框内滚动量"即可，画布缩放（ReactFlow 的 transform）不影响它。 */
  const handle = document.createElement("div");
  handle.title = "拖这里改提示词框高度";
  handle.style.cssText =
    "position:absolute;left:100%;top:50%;transform:translateY(-50%);margin-left:2px;" +
    "width:7px;height:26px;border-radius:4px;cursor:ns-resize;z-index:10;" +
    "background:rgba(255,255,255,.20);box-shadow:inset 0 0 0 1px rgba(0,0,0,.35)";
  // 手柄不参与节点/画布的拖拽
  for (const t of ["pointerdown", "mousedown", "click", "dblclick"]) {
    handle.addEventListener(t, (ev) => ev?.stopPropagation?.());
  }

  const stickHandle = () => {
    try {
      const top = (el.offsetTop || 0) - (el.scrollTop || 0) + (el.offsetHeight || 0) / 2;
      handle.style.top = `${Math.round(top)}px`;
    } catch (e) { /* 忽略 */ }
  };

  let dragFrom = null;              // {y, h} 按下时的指针位置和框高
  handle.addEventListener("pointerdown", (ev) => {
    if ((ev?.button ?? 0) !== 0) return;
    ev.preventDefault?.();
    dragFrom = { y: Number(ev.clientY) || 0, h: el.offsetHeight || readH() };
    try { handle.setPointerCapture?.(ev.pointerId); } catch (e) { /* 忽略 */ }
  });
  handle.addEventListener("pointermove", (ev) => {
    if (!dragFrom) return;
    ev.preventDefault?.();
    const y = Number(ev.clientY) || 0;
    const box = el.parentElement;
    const zoom = box && box.offsetHeight ? (box.getBoundingClientRect().height / box.offsetHeight) : 1;
    let h = Math.round(dragFrom.h + (y - dragFrom.y) / (zoom || 1));
    h = Math.max(BOX_MIN_H, Math.min(BOX_MAX_H, h));
    if (Math.abs(h - last) < 3) { stickHandle(); return; }
    const delta = h - last;
    last = h;
    node.properties = node.properties || {};
    node.properties[key] = h;
    el.style.height = `${h}px`;
    // 节点跟着长/缩同样的高度，否则框会盖住下面的面板
    try {
      if (node.size) node.setSize([node.size[0], Math.max(240, node.size[1] + delta)]);
      node.arrange?.();
      node.setDirtyCanvas?.(true, true);   // setSize 不会自己把画布标脏，不重画控件还留在原位
    } catch (e) { /* 忽略 */ }
    stickHandle();
  });
  const endResize = () => { dragFrom = null; };
  handle.addEventListener("pointerup", endResize);
  handle.addEventListener("pointercancel", endResize);
  window.addEventListener("pointerup", endResize);

  // 手柄定位在"文本框所在的容器"上（框是 position:absolute，容器得是 relative 才有参照）
  try {
    const host = el.parentElement;
    if (host) {
      if (window.getComputedStyle?.(host)?.position === "static") host.style.position = "relative";
      host.append(handle);
    }
  } catch (e) { /* 忽略：挂不上就算了，框本身还能用 */ }

  let last = readH();
  stickHandle();

  // 统一入口：按指针位移算出来的高度在这里落地（写工作流 + 元素内联高度 + 节点跟着长/缩）
  function applyHeight(h) {
    const v = Math.max(BOX_MIN_H, Math.min(BOX_MAX_H, Math.round(h)));
    if (Math.abs(v - last) < 2) return;               // 1px 抖动忽略
    const delta = v - last;
    last = applyH(v);
    el.style.height = `${v}px`;
    try {
      if (node.size) node.setSize([node.size[0], Math.max(240, node.size[1] + delta)]);
      node.arrange?.();
      node.setDirtyCanvas?.(true, true);              // setSize 不会自己标脏画布，不重画控件还留在原位
    } catch (e) { /* 忽略 */ }
  }
  el.addEventListener("pointermove", (ev) => {
    if (!grip) return;
    onGripMove(Number(ev.clientY) || 0);
  });
  // 原生拖拽时指针可能被浏览器捕获、事件不再落到元素上 —— 补一条 window 上的（幂等）
  window.addEventListener("pointermove", (ev) => {
    if (!grip) return;
    onGripMove(Number(ev.clientY) || 0);
  });
  function onGripMove(y) {
    grip.nowY = y;
    if (Math.abs(y - grip.y) < 2) return;              // 指针没动就别去动高度
    applyHeight(grip.h + (y - grip.y));
  }

  // 框内滚动、节点重排都会挪动文本框，手柄得跟着走。
  // 改高度只走 applyHeight，而 applyHeight 只由"按在右下角拖"触发 ——
  // 滚动/重排/内容变高都不可能被写进工作流。
  el.addEventListener("scroll", stickHandle);
  let ro = null;
  if (typeof ResizeObserver === "function") {
    ro = new ResizeObserver(() => {
      stickHandle();
      const h = Math.round(el.offsetHeight || 0);
      if (!h) return;
      if (!grip) { last = Math.max(BOX_MIN_H, Math.min(BOX_MAX_H, h)); return; }
      // 拖动中：浏览器自己的拖拽也会直接改元素高度，这里按"指针位移"记一遍，两边不会打架
      onGripMove(Number(grip.nowY ?? grip.y));
    });
    ro.observe(el);
  }
  node.nai_dispose = () => { try { ro?.disconnect?.(); } catch (e) { /* 忽略 */ } };

  /* 诊断：只在 BOX_DEBUG = true 时记账。规则简化后要查的东西少了，
     只留"按下位置 / 框高有没有变 / 选择范围 / 节点有没有漂"这几项。 */
  const BOX_DEBUG = false;   // 要查就把这里改回 true（改完 Ctrl+Shift+R 生效）
  let dbg = null;
  if (BOX_DEBUG) {
    const now = () => (window.performance?.now ? window.performance.now() : Date.now());
    el.addEventListener("mousedown", (ev) => {
      if ((ev?.button ?? 0) !== 0) return;
      try {
        const r = el.getBoundingClientRect();
        dbg = {
          t0: now(),
          x: Math.round(ev?.offsetX ?? -1), y: Math.round(ev?.offsetY ?? -1),
          w: Math.round(el.clientWidth || r.width), h: Math.round(el.clientHeight || r.height),
          h0: Math.round(el.offsetHeight), scroll0: el.scrollTop,
          sel0: [el.selectionStart, el.selectionEnd],
          pos0: [Math.round(node.pos?.[0] ?? 0), Math.round(node.pos?.[1] ?? 0)],
          left: false,
        };
      } catch (e) { dbg = null; }
    });
    el.addEventListener("mouseleave", (ev) => {
      if (dbg && ((ev?.buttons ?? 1) & 1) && !dbg.left) {
        dbg.left = true;
        console.log("[提示词框诊断] 拖拽中指针离开了框（左键还按着）");
      }
    });
    window.addEventListener("mouseup", () => {
      if (!dbg) return;
      const d = dbg;
      dbg = null;
      const pos1 = [Math.round(node.pos?.[0] ?? 0), Math.round(node.pos?.[1] ?? 0)];
      const line = "本次拖拽"
        + `｜按下(${d.x},${d.y}) 框${d.w}x${d.h}`
        + `｜框高 ${d.h0}→${Math.round(el.offsetHeight)}`
        + `｜选择 ${d.sel0[0]}→${el.selectionStart} ~ ${d.sel0[1]}→${el.selectionEnd}`
        + `｜框内滚动 ${d.scroll0}→${el.scrollTop}`
        + `｜节点位置 ${d.pos0.join(",")}→${pos1.join(",")}`
        + `｜中途离开框=${d.left ? "是" : "否"}`
        + `｜耗时 ${Math.round(now() - d.t0)}ms`;
      // 三条路都给：控制台 / ComfyUI 日志 / 节点自己的面板
      console.log("[提示词框诊断] " + line);
      try {
        const api = window.comfyAPI?.api?.api ?? app?.api;
        const base = api?.apiURL ? api.apiURL("") : "";
        const payload = `[${name}] ${line}`;
        const post = (url, body) => fetch(base + url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        // 专用接口要重启 ComfyUI 才有；没好就退回"已加载"那条老路（它只写日志，不动数据）
        Promise.resolve(post("/nai_quick/debug", { msg: payload }))
          .then((r) => {
            if (!r || !r.ok) throw new Error("no debug route");
          })
          .catch(() => post("/nai_quick/loaded", { version: "诊断→" + payload }).catch(() => {}));
      } catch (e) { /* 忽略：诊断失败不影响任何功能 */ }
      try {
        if (node.nai_panel?.est) node.nai_panel.est.textContent += "\n提示词框诊断：" + line;
      } catch (e) { /* 忽略 */ }
    });
  }

  /* 为什么这里没有"选择锁"了（2026-09-27 拆掉）：
     上一版为了防"拖选跨出框就多选 1~2 行"，在指针出框期间每帧 preventDefault +
     把选择范围设回去。结果和浏览器自己的扩选互相抢 —— 用户实测"慢慢对齐反而更飘"。
     现在框内按下不挂任何监听：选字交给浏览器原生，一个字节都不干预。
     高度只由那颗手柄改，所以也不存在"选字被当成拉框"这条路了。 */
}

// 方向用三个按钮：点一下就能改。真正的值还是存在 size_direction 这个控件里
// （后端要读它），按钮挂好之后把这个下拉框隐藏掉，避免出现两套控件。
const BTN_CSS =
  "flex:1;padding:4px 6px;cursor:pointer;border-radius:5px;font:12px sans-serif;" +
  "background:transparent;border:1px solid rgba(255,255,255,.18);color:var(--input-text,#ddd)";

const BTN_ROW_H = 32;   // 三个按钮那一行的可见高度

// 方向用三个按钮：点一下就能改。真正的值还是存在 size_direction 这个控件里
// （后端要读它），按钮挂好之后把这个下拉框隐藏掉，避免出现两套控件。
function makeDirectionButtons(node) {
  const w = wv(node, "size_direction");
  if (!w) return null;

  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;gap:4px;padding:2px 0;min-width:240px";
  const btns = {};
  for (const name of DIRECTIONS) {
    const b = document.createElement("button");
    b.textContent = name;
    b.style.cssText = BTN_CSS;
    btns[name] = b;
    wrap.append(b);
  }

  // 高亮要显示"这次真的会用哪个方向"：开着「尺寸跟随参考图比例」时后端按参考图朝向定，
  // 所以那时按钮高亮跟参考图走（但不改存下来的值 —— 关掉跟随还能回到你自己的选择）。
  const effectiveDir = () => {
    const o = refOrientation(node);
    return o && bv(node, "follow_reference", true) ? o : w.value;
  };

  const paint = () => {
    const cur = effectiveDir();
    for (const name of DIRECTIONS) {
      const on = cur === name;
      const b = btns[name];
      b.style.background = on ? "rgba(80,160,255,.22)" : "transparent";
      b.style.borderColor = on ? "#6aa9ff" : "rgba(255,255,255,.18)";
      b.style.fontWeight = on ? "600" : "400";
    }
  };

  for (const name of DIRECTIONS) {
    btns[name].addEventListener("click", () => {
      // 点方向按钮 = 明确要这个方向。此时必须把「尺寸跟随参考图比例」关掉，
      // 否则后端会按参考图比例把方向盖掉 —— 表现就是"点横图/方图都没用，永远出竖图"。
      const fw = wv(node, "follow_reference");
      if (fw?.value) {
        fw.value = false;
        node.onWidgetChanged?.("follow_reference", false, true, fw);
        node.setDirtyCanvas?.(true, true);   // 勾选框是画在画布上的，得重画
      }
      if (w.value !== name) {
        const old = w.value;
        w.value = name;
        w.callback?.(name);
        node.onWidgetChanged?.(w.name, name, old, w);
      }
      paint();
    });
  }
  paint();

  const panel = node.addDOMWidget("nai_direction", "nai_direction", wrap, {
    getValue: () => "", setValue: () => {},
  });
  if (!panel) return null;
  panel.serialize = false;
  panel.options.getMinHeight = () => slotOf(BTN_ROW_H);
  panel.options.getMaxHeight = () => slotOf(BTN_ROW_H);

  // 挪到「画面方向」下拉框原来的位置（也就是「尺寸档位」下面）。
  // indexOf 要是 -1，splice(-1,1) 会删掉最后一个控件，所以先确认索引有效。
  const from = node.widgets.indexOf(panel);
  const at = node.widgets.indexOf(w);
  if (from >= 0 && at >= 0) {
    node.widgets.splice(from, 1);
    node.widgets.splice(at, 0, panel);
  }
  w.hidden = true;
  node.nai_dir_paint = paint;   // 值被别处（比如跟随参考图）改掉时，用它重画高亮
  return { panel, paint };
}

// ---- 可折叠分组 ----
// 每组一个细标题条（DOM，点一下收起/展开）。收起 = 把组里控件的 hidden 置为 true，
// 前端布局会跳过隐藏控件，节点就变矮了 —— 不用滚动也能看全。
// 展开/收起状态跟着工作流存在 node.properties 里。
const HEADER_H = 20;          // 标题条的可见高度
const NODE_MIN_H = 340;       // 全收起时节点也不至于太矮

const GROUP_DEFS = [
  // 常驻不折叠的只有四样：正面提示词、横竖方按钮、参考图那一行、底部点数面板。
  // 其余（含尺寸/负面词/参考类型等）全部收进「设置」这唯一一个文件夹。
  { key: "setup", title: "设置（尺寸 / 负面词 / 模型 / 令牌 / 步数 / 种子）", open: false,
    names: ["size_tier", "negative", "size_direction", "token", "proxy", "model",
            "follow_reference", "steps", "seed", "ref_type", "ref_strength", "ref_fidelity",
            "characters", "upload"] },
];

// 这些控件永远不显示（被别的东西接管，或还没做好），展开分组时也不能把它们放出来
const ALWAYS_HIDDEN = ["size_direction", "characters"];

function groupOpen(node, def) {
  const saved = node.properties?.[`nai_fold_${def.key}`];
  return saved === undefined ? def.open : !!saved;
}

function applyGroup(node, def, open) {
  for (const name of def.names) {
    const w = wv(node, name);
    if (!w) continue;
    w.hidden = ALWAYS_HIDDEN.includes(name) ? true : !open;
  }
  node.properties = node.properties || {};
  node.properties[`nai_fold_${def.key}`] = open;
}

// 收起/展开后要把节点高度重新按内容算一遍，否则底下会留一大块空白
function fitNodeHeight(node) {
  try {
    const need = Math.max(NODE_MIN_H, node.computeSize?.()[1] ?? 0);
    if (Math.abs((node.size?.[1] ?? 0) - need) > 2) node.setSize([node.size[0], need]);
    node.arrange?.();
    node.setDirtyCanvas?.(true, true);
  } catch (e) { /* 忽略 */ }
}

// ---- 参考图那一行：一个按钮一分为二（左=参考图1，右=参考图2）----
// 只填一半就用那一张；两半各填一张就两张一起发（官方规则：多张是"混合"生效，
// 不是各自对应一个角色；每张额外 +5 Anlas）。
// 真正的值还是存在 reference / reference2 这两个控件里（后端要读），下拉本身隐藏。
function setupReferenceRow(node) {
  const w1 = wv(node, "reference");
  const w2 = wv(node, "reference2");
  if (!w1 || !w2) return;

  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:6px;align-items:stretch;min-width:240px";

  const mkHalf = (label, w) => {
    const box = document.createElement("div");
    box.style.cssText =
      "flex:1;display:flex;align-items:center;gap:4px;min-width:0;padding:1px 4px;" +
      "border:1px solid rgba(255,255,255,.18);border-radius:5px;background:rgba(0,0,0,.18)";
    const tag = document.createElement("span");
    tag.textContent = label;
    tag.style.cssText = "font:11px sans-serif;opacity:.55;flex-shrink:0";
    const sel = document.createElement("select");
    sel.style.cssText =
      "flex:1;min-width:0;font:11px sans-serif;padding:1px 2px;border:none;outline:none;" +
      "background:transparent;color:var(--input-text,#ddd)";
    const up = document.createElement("button");
    up.textContent = "上传";
    up.style.cssText =
      "font:10px sans-serif;padding:1px 5px;flex-shrink:0;cursor:pointer;border-radius:4px;" +
      "background:transparent;border:1px solid rgba(255,255,255,.2);color:var(--input-text,#ddd)";
    box.append(tag, sel, up);

    const fill = () => {
      const options = Array.isArray(w.options?.values) ? w.options.values : [];
      const keep = String(w.value ?? options[0] ?? "");
      sel.replaceChildren();
      const list = options.length ? options : [keep || "(不使用，随机画)"];
      for (const opt of list) {
        const o = document.createElement("option");
        o.value = String(opt);
        o.textContent = String(opt) === REF_NONE ? "不使用" : String(opt);
        sel.append(o);
      }
      sel.value = list.map(String).includes(keep) ? keep : String(list[0]);
      if (sel.value !== keep) setRef(node, w, sel.value);
    };
    sel.addEventListener("change", () => setRef(node, w, sel.value));
    up.addEventListener("click", () => pickAndUpload(node, w, sel, fill));
    fill();
    return { box, sel, fill };
  };

  const left = mkHalf("图1", w1);
  const right = mkHalf("图2", w2);
  row.append(left.box, right.box);

  const panel = node.addDOMWidget("nai_reference", "nai_reference", row, {
    getValue: () => "", setValue: () => {},
  });
  if (!panel) return;
  panel.serialize = false;
  panel.options = panel.options || {};
  panel.options.getMinHeight = () => slotOf(REF_ROW_H);
  panel.options.getMaxHeight = () => slotOf(REF_ROW_H);

  // 摆到两个隐藏下拉的位置（也就是横竖方按钮下面）
  const at = node.widgets.findIndex((x) => x.name === "reference");
  const from = node.widgets.indexOf(panel);
  if (from >= 0 && at >= 0) {
    node.widgets.splice(from, 1);
    node.widgets.splice(at, 0, panel);
  }
  node.nai_ref_row = { row, left, right, panel };
  return node.nai_ref_row;
}

// 把值写回控件（并通知节点刷新预估、读取参考图尺寸）
function setRef(node, w, value) {
  const old = w.value;
  w.value = value;
  try { w.callback?.(value); } catch (e) { /* 忽略 */ }
  node.onWidgetChanged?.(w.name, value, old, w);
}

// 上传：走 ComfyUI 自己的上传接口，传完把它加进下拉并选中
async function pickAndUpload(node, w, sel, refill) {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/*";
  inp.onchange = async () => {
    const f = inp.files?.[0];
    if (!f) return;
    try {
      const form = new FormData();
      form.append("image", f);
      form.append("overwrite", "true");
      const r = await fetch("/upload/image", { method: "POST", body: form });
      const data = await r.json();
      if (!data?.name) throw new Error(data?.error || "上传失败");
      const name = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
      const options = Array.isArray(w.options?.values) ? w.options.values : [];
      if (!options.includes(name)) options.push(name);
      w.options.values = options;
      setRef(node, w, name);
      refill();
      sel.value = name;
    } catch (e) {
      console.warn("[NAI 快捷出图] 参考图上传失败：", e);
    }
  };
  inp.click();
}

function setupFoldGroups(node) {
  // 界面重排（后端 INPUT_TYPES 顺序不动，只是摆位置）：
  //   1) 横竖方按钮挪到正面提示词下面（原来负面词的位置）
  //   2) 参考类型/强度/保真度挪到参考图那一行下面
  //   3) 负面词挪进「尺寸与负面词」组里（尺寸档位后面）
  // 存值是按控件顺序走的，这里全是确定性的移动，且载入时会按名字纠正，老工作流不受影响。
  const moveTo = (name, afterName) => {
    const from = node.widgets.findIndex((w) => w.name === name);
    if (from < 0) return;
    const at = node.widgets.findIndex((w) => w.name === afterName);
    if (at < 0) return;
    const [w] = node.widgets.splice(from, 1);
    const now = node.widgets.findIndex((x) => x.name === afterName);
    node.widgets.splice(now + 1, 0, w);
  };

  // 顺序目标：正面词 → 按钮 → 参考图（单独一行）→ 设置（其余全在里面）
  // 注意：必须先把按钮挪上去，再让别的控件"跟在按钮下面"，否则会插到旧位置去
  moveTo("nai_direction", "positive");       // 横竖方按钮挪到正面词下面
  moveTo("reference2", "reference");         // 参考图2 紧跟在参考图1 后面（界面上会被合成一行两半）
  moveTo("reference", "nai_direction");      // 参考图这一行单独跟在按钮下面
  moveTo("size_tier", "reference2");         // 设置组里：先尺寸，再负面词
  moveTo("size_direction", "size_tier");
  moveTo("negative", "size_direction");
  moveTo("ref_type", "seed");                // 参考类型/强度/保真度排在种子后面
  moveTo("ref_strength", "ref_type");
  moveTo("ref_fidelity", "ref_strength");
  // 隐藏两个真下拉（界面上由「参考图」那一行的两半接管）
  for (const name of ["reference", "reference2"]) {
    const w = wv(node, name);
    if (w) w.hidden = true;
  }

  for (const def of GROUP_DEFS) {
    const el = document.createElement("div");
    el.style.cssText =
      "display:flex;align-items:center;gap:6px;padding:1px 7px;cursor:pointer;user-select:none;" +
      "font:11px sans-serif;color:rgba(255,255,255,.78);background:rgba(255,255,255,.07);" +
      "border:1px solid rgba(255,255,255,.13);border-radius:5px";
    const arrow = document.createElement("span");
    arrow.style.cssText = "opacity:.85;width:9px";
    el.append(arrow);
    const label = document.createElement("span");
    label.textContent = def.title;
    el.append(label);

    let panel = null;
    try {
      panel = node.addDOMWidget(`nai_fold_${def.key}`, "nai_fold", el, {
        getValue: () => "", setValue: () => {},
      });
    } catch (e) {
      console.warn("[NAI 快捷出图] 分组标题条创建失败：", e);
    }
    const paint = () => { arrow.textContent = groupOpen(node, def) ? "▾" : "▸"; };
    el.addEventListener("click", () => {
      const open = !groupOpen(node, def);
      applyGroup(node, def, open);
      paint();
      fitNodeHeight(node);
    });

    if (panel) {
      panel.serialize = false;
      panel.options = panel.options || {};
      panel.options.getMinHeight = () => slotOf(HEADER_H);
      panel.options.getMaxHeight = () => slotOf(HEADER_H);
      // 标题条放到该组第一个控件前面
      const first = def.names.map((n) => node.widgets.findIndex((w) => w.name === n))
        .filter((i) => i >= 0).sort((a, b) => a - b)[0];
      const from = node.widgets.indexOf(panel);
      if (from >= 0 && first !== undefined) {
        node.widgets.splice(from, 1);
        node.widgets.splice(first, 0, panel);
      }
    }
    applyGroup(node, def, groupOpen(node, def));
    paint();
    def._paint = paint;     // 供别处（比如恢复默认）刷新箭头
  }
  fitNodeHeight(node);
}

// ---- Anlas 预估（与后端 anlas.py 同公式）----
function estimate(width, height, steps, n, strength, opus) {
  const area = Math.max(1, width | 0) * Math.max(1, height | 0);
  const st = Math.max(1, steps | 0);
  const ns = Math.max(1, n | 0);
  const sf = strength && strength > 0 ? strength : 1.0;
  const base = Math.ceil(2.951823174884865e-6 * area + 5.753298233447344e-7 * area * st);
  const raw = base * sf;
  const per = Math.max(Math.ceil(raw), 2);
  const over = raw > 140;
  const free = !!opus && area <= 1048576 && st <= 28;
  const bill = free ? Math.max(0, ns - 1) : ns;
  return { total: per * bill, per, free, over };
}

function closestPreset(w, h, tier) {
  const target = w / Math.max(1, h);
  const table = SIZE_PRESETS[tier] || SIZE_PRESETS["常规图"];
  let best = null;
  for (const key of Object.keys(table)) {
    const [pw, ph] = table[key];
    const err = Math.abs(pw / ph - target);
    if (best === null || err < best[0]) best = [err, table[key]];
  }
  return best ? best[1] : table["竖图"];
}

// 两半参考图里真正选了的那几张（同一张选在两边时只算一次）
function refValues(node) {
  const raw = [sv(node, "reference", NO_REFERENCE), sv(node, "reference2", NO_REFERENCE)]
    .filter((v) => v && v !== NO_REFERENCE);
  return [...new Set(raw)];
}
// 「尺寸跟随参考图」按第一张非空的参考图算（只填图2 时就用图2）
const firstRefValue = (node) => refValues(node)[0] || NO_REFERENCE;

// 目标尺寸：有参考图且开启跟随时按参考图比例挑（只在所选档位里挑），否则用档位+方向算
function resolveSize(node) {
  const tier = sv(node, "size_tier", "常规图");
  const dir = sv(node, "size_direction", "竖图");
  const table = SIZE_PRESETS[tier] || SIZE_PRESETS["常规图"];
  const picked = table[dir] || table["竖图"];
  const ref = firstRefValue(node);
  const follow = bv(node, "follow_reference", true);
  if (ref && ref !== NO_REFERENCE && follow && node.nai_ref_size) {
    return [closestPreset(node.nai_ref_size[0], node.nai_ref_size[1], tier), `${tier}·跟随参考图`];
  }
  return [picked, `${tier} · ${dir}`];
}

// 角色提示词的行数（一行一个角色，空行和 # 注释不算）
const countCharacters = (text) =>
  String(text || "").split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).length;

function refreshEstimate(node, panel) {
  const [size, how] = resolveSize(node);
  const [width, height] = size;
  const refType = sv(node, "ref_type", "角色");
  const steps = num(node, "steps", 28);
  const charCount = countCharacters(sv(node, "characters", ""));
  const refCount = refValues(node).length;

  // 精确参考按张数另外收钱：官方文档写的是每张图 +5 Anlas（免费档也照收）
  const refSurcharge = 5 * refCount;
  const ePlain = estimate(width, height, steps, 1, 1.0, false);
  const eOpus = estimate(width, height, steps, 1, 1.0, true);
  ePlain.total += refSurcharge;
  eOpus.total += refSurcharge;
  if (refSurcharge) eOpus.free = false;      // 免的是基础费，参考费照收

  // 面板只留最要紧的几件事（2026-09-27 按用户要求精简）：
  //   1024×1024常规 · 方｜ 随机
  //   预计消耗：0
  //   步数 28
  // how 里带的是「常规图 · 方图」「常规图·跟随参考图」这种，这里去掉"图"字缩短
  const shortHow = String(how || "").replace(/图/g, "") || "";
  const mode = refCount ? `精确参考×${refCount}·${refType}` : "随机";
  let text = `${width}×${height}${shortHow}｜ ${mode}`
    + (charCount ? ` ｜ 角色×${charCount}` : "")
    + (refSurcharge ? ` ｜ 参考费 +${refSurcharge}` : "");
  if (ePlain.over) {
    text += `\n⚠ 参数过大：单张预估超过官方 140 Anlas 上限，服务器会拒绝出图`;
  } else if (node.nai_opus === true) {
    text += `\n预计消耗：${eOpus.total}`;
    panel.est.title = eOpus.free ? "Opus 免费额度内（面积 ≤1024x1024 且步数 ≤28）" : "Opus 订阅";
  } else if (node.nai_opus === false) {
    text += `\n预计消耗：${ePlain.total}`;
    panel.est.title = "非 Opus 订阅：每张都扣点数";
  } else {
    // 还没测过连接 → 不知道档位。两种可能都报出来；要是两种一样（比如超了免费范围），就只报一个数
    text += eOpus.total === ePlain.total
      ? `\n预计消耗：${ePlain.total}`
      : `\n预计消耗：${eOpus.total} 或 ${ePlain.total}`;
    panel.est.title = eOpus.total === ePlain.total
      ? "Opus 与非 Opus 这次一样（超出免费范围，或用了精确参考）"
      : `还没测过连接：Opus ${eOpus.total} ／ 非 Opus ${ePlain.total}\n`
        + "点一下「测试连接」就知道自己是哪种";
  }
  text += `\n步数 ${steps}`;
  panel.est.textContent = text;
  panel.est.style.background = ePlain.over ? "rgba(255,80,80,.15)" : "rgba(80,160,255,.12)";
  // 前端不支持 DOM 控件时的兜底：把同一段文字塞进普通文本框
  if (panel.fallback) panel.fallback.value = text;
}

// 参考图的朝向。开「尺寸跟随参考图比例」时后端按它定方向，
// 所以三个按钮的高亮也得跟着它 —— 不然会出现"高亮写着横图、出的是竖图"。
function refOrientation(node) {
  const s = node.nai_ref_size;
  if (!s || !s[0] || !s[1]) return null;
  if (s[0] === s[1]) return "方图";
  return s[0] > s[1] ? "横图" : "竖图";
}

// 读参考图真实像素尺寸（跟随比例要用）
function loadRefSize(node, panel) {
  const ref = firstRefValue(node);      // 两半里第一张非空的（只填图2 就用图2）
  if (!ref || ref === NO_REFERENCE) {
    node.nai_ref_size = null;
    refreshEstimate(node, panel);
    return;
  }
  const parts = String(ref).split("/");
  const filename = parts.pop();
  const subfolder = parts.join("/");
  const url = `/view?filename=${encodeURIComponent(filename)}&type=input` +
    (subfolder ? `&subfolder=${encodeURIComponent(subfolder)}` : "") + `&t=${Date.now()}`;
  const img = new Image();
  img.onload = () => {
    node.nai_ref_size = [img.naturalWidth, img.naturalHeight];
    node.nai_dir_paint?.();   // 参考图朝向出来了，按钮高亮跟着对齐
    refreshEstimate(node, panel);
  };
  img.onerror = () => {
    node.nai_ref_size = null;
    refreshEstimate(node, panel);
  };
  img.src = url;
}

async function postJSON(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return await r.json();
}

function makePanel() {
  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:4px;padding:4px 0;min-width:320px";

  const est = document.createElement("div");
  est.className = "naiq-est";
  est.style.cssText =
    "font:12px sans-serif;padding:6px 8px;border-radius:6px;background:rgba(80,160,255,.12);" +
    "border:1px solid rgba(80,160,255,.35);color:var(--input-text,#ddd);white-space:pre-line";

  const btn = document.createElement("button");
  btn.textContent = "测试连接 / 查余额";
  btn.style.cssText =
    "padding:5px 8px;cursor:pointer;border-radius:5px;font:12px sans-serif;" +
    "background:var(--comfy-input-bg,#2a2a2a);color:var(--input-text,#ddd);" +
    "border:1px solid rgba(255,255,255,.15)";

  // 「关于」：实心圆 i，贴在「测试连接」右侧（不占额外一行）
  const about = document.createElement("div");
  about.textContent = "i";
  about.title = "关于 / 使用说明";
  about.style.cssText =
    "width:20px;height:20px;flex:none;border-radius:50%;cursor:pointer;" +
    "display:flex;align-items:center;justify-content:center;" +
    "font:italic 700 13px Georgia,'Times New Roman',serif;line-height:1;" +
    "color:#16202c;background:rgba(140,180,255,.85);border:1px solid rgba(140,180,255,.95)";
  // 按下就拦：不然点它等于在画布上按了一下（会顺手拖节点）
  for (const t of ["pointerdown", "mousedown", "dblclick"]) {
    about.addEventListener(t, (ev) => { ev?.stopPropagation?.(); ev?.preventDefault?.(); });
  }
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex;align-items:center;gap:6px";
  btn.style.flex = "1";
  btnRow.append(btn, about);

  const status = document.createElement("div");
  status.style.cssText = "font:11px sans-serif;color:#9a9a9a;white-space:pre-line;min-height:14px";

  // 出图后显示这次的真实种子（种子框写 0 时，真实值是后端随机出来再回传的）
  const seedLine = document.createElement("div");
  seedLine.style.cssText =
    "font:12px monospace;color:#8fc2ff;white-space:pre-line;min-height:0;user-select:text";

  wrap.append(est, seedLine, btnRow, status);
  return { wrap, est, btn, btnRow, about, status, seedLine, aboutPanel: null, fallback: null };
}

// 「关于」页：屏幕居中的对话框（不是跟着按钮走的那种小浮层）。
// 说明有九节、近千字，居中最容易读；遮罩只拦点击、不拦滚轮，读的时候画布还能滚。
function closeAbout(panel) {
  if (!panel?.el) return;
  panel.el.style.display = "none";
  try {
    (panel.doc ?? (typeof document !== "undefined" ? document : null))
      ?.removeEventListener?.("keydown", panel.onKey);
  } catch (e) { /* 忽略 */ }
}
function openAbout(panel) {
  if (!panel?.el) return;
  panel.el.style.display = "flex";
  try {
    (panel.doc ?? (typeof document !== "undefined" ? document : null))
      ?.addEventListener?.("keydown", panel.onKey);
  } catch (e) { /* 忽略 */ }
}
function setupAbout(panel) {
  if (!panel || panel.el) return panel?.el;
  const doc = (panel && panel.doc) || (typeof document !== "undefined" ? document : null);
  if (!doc) return null;
  const body = doc.createElement("div");
  body.style.cssText = "position:fixed;inset:0;z-index:10050;display:none;" +
    "align-items:center;justify-content:center;background:rgba(0,0,0,.45)";
  const card = doc.createElement("div");
  card.style.cssText =
    "width:560px;max-width:calc(100vw - 40px);height:420px;max-height:calc(100vh - 40px);" +
    "display:flex;flex-direction:column;box-sizing:border-box;border-radius:10px;" +
    "background:#232a36;border:1px solid rgba(140,180,255,.4);" +
    "box-shadow:0 16px 40px rgba(0,0,0,.55);overflow:hidden";
  const bar = doc.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:8px;flex:none;" +
    "padding:7px 10px;border-bottom:1px solid rgba(255,255,255,.12);font:12px sans-serif";
  const title = doc.createElement("span");
  title.textContent = "NAI 云端版 · 使用说明";
  title.style.cssText = "color:rgba(255,255,255,.88)";
  const author = doc.createElement("span");
  author.textContent = `作者：${ABOUT_AUTHOR}`;
  author.style.cssText = "opacity:.55";
  const ver = doc.createElement("span");
  ver.textContent = VERSION;
  ver.style.cssText = "margin-left:auto;font:11px monospace;color:#8fc2ff";
  const btnClose = doc.createElement("span");
  btnClose.textContent = "×";
  btnClose.title = "关闭（Esc）";
  btnClose.style.cssText = "cursor:pointer;padding:0 4px;opacity:.75;font-size:15px";
  btnClose.addEventListener("click", () => closeAbout(panel));
  bar.append(title, author, ver, btnClose);
  const bodyBox = doc.createElement("div");
  bodyBox.style.cssText = "flex:1 1 auto;min-height:0;overflow:auto;padding:10px 12px;" +
    "font:12px/1.65 sans-serif;color:rgba(255,255,255,.86)";
  const intro = doc.createElement("div");
  intro.textContent = ABOUT_INTRO;
  intro.style.cssText = "opacity:.75;margin-bottom:10px";
  bodyBox.append(intro);
  for (const [head, lines] of ABOUT_SECTIONS) {
    const h = doc.createElement("div");
    h.textContent = head;
    h.style.cssText = "margin:12px 0 4px;color:#9fd0ff;font-weight:600";
    const pre = doc.createElement("div");
    pre.textContent = lines.join("\n");
    pre.style.cssText = "white-space:pre-wrap;font:12px/1.7 monospace;opacity:.92";
    bodyBox.append(h, pre);
  }
  card.append(bar, bodyBox);
  body.append(card);
  // 点暗处关闭；点卡片内不关
  const inside = (ev) => card === ev?.target || (typeof card.contains === "function" && card.contains(ev?.target));
  for (const t of ["click", "pointerdown", "mousedown"]) {
    body.addEventListener(t, (ev) => {
      ev?.stopPropagation?.();
      if (t === "click" && !inside(ev)) closeAbout(panel);
    });
  }
  panel.onKey = (ev) => { if (ev?.key === "Escape") closeAbout(panel); };
  try { (doc.body ?? doc.documentElement)?.appendChild?.(body); } catch (e) { /* 忽略 */ }
  panel.el = body;
  panel.bodyBox = bodyBox;
  panel.doc = doc;
  return body;
}

// ---- 剩余额度（Opus「Generations remaining」）----
// 接口 /user/subscription 里的 usage.percent **就是剩余百分比**：
// 官方站点上写的是 "X% of Opus Generations remaining"（汉化脚本里抓到的原文），
// 而接口给的数正好等于站点上那个数（实测：接口 15，官网也显示 15%）。
// ⚠️ 2026-09-25 之前这里显示的是 100 − percent（方向反了，把"剩余 25%"显示成"剩余 75%"）。
//
// ⚠️ 2026-09-27 第二个坑：`usage.timeUntilNextPercent` **不是"还剩多少秒"，而是"回升 1% 的周期长度"**
// （实测：隔一段时间再查，这个数还是 7888，不会变小）。
// 以前把它当"截止时间"，而且**每 5 分钟重查一次就把倒计时重置一遍** ——
// 周期 2 小时 11 分、重查 5 分钟一次，倒计时永远走不到 0，百分比永远不涨。
// 用户一句反问戳破了：「8:00 查是 59:00，8:30 刷新再查还是 59:00，这合理吗？」
// 现在：倒计时从"上一次百分比变化"的那一刻起算，**刷新到同一个百分比不重置**；
// 只有服务器给的百分比真的变了，才按新周期重新开始。
//
// 显示两行：
//     0   丨15%
//     451ms 丨 1:23:33  (每 2:11:28 回升 1%)
// 第 1 行 = Anlas 点数 丨 剩余百分比；第 2 行 = 延迟 丨 距下次回升的倒计时 + 周期长度。
//
// 倒计时**完全本地算**，所以每 1 秒重画一次、看着就是秒动的，跟联网查询成不成功毫无关系。
const USAGE_REFRESH_MS = 5 * 60 * 1000;    // 每 5 分钟重新问一次（平时靠本地推算，不打扰服务器）
const USAGE_TICK_MS = 1000;                // 每秒重画（纯文本，不发请求）

function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, "0");
  return h ? `${h}:${mm}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

// 把刚查到的一笔额度并进推算状态：
//   百分比没变 → **保留原来的周期起点**（否则每 5 分钟重查一次就把倒计时清零，永远走不到 +1%）
//   百分比变了 → 说明刚好跨过一个回升点（或你画了几张），从这一刻起算新周期
function mergeUsage(prev, now, points, latency) {
  const same = prev && prev.pct === now.pct && prev.cycleFrom;
  return {
    pct: now.pct,                    // 基准百分比（服务器给的原始值）
    nextIn: now.nextIn,              // 周期长度（秒）
    at: Date.now(),                  // 上次查询时间（只用于判断该不该重查）
    cycleFrom: same ? prev.cycleFrom : Date.now(),
    points,
    latency,
  };
}

// 由推算状态算出"此刻"的百分比和倒计时（纯本地，不发请求）
function usageNow(u, t = Date.now()) {
  const nextIn = u?.nextIn > 0 ? u.nextIn : 0;
  if (!nextIn) return { pct: u?.pct ?? null, left: 0, cycles: 0 };
  const elapsed = (t - (u.cycleFrom ?? u.at)) / 1000;
  const cycles = Math.floor(elapsed / nextIn);          // 这段时间跨过了几个回升点
  const left = nextIn - (elapsed % nextIn);             // 距下一个回升点还有多少秒
  return { pct: (u.pct ?? 0) + cycles, left, cycles };
}

// 按"周期起点 + 周期长度"算出此刻的剩余百分比和倒计时，并画出两行字。纯本地计算，不发请求。
function paintUsage(node, panel) {
  const u = node.nai_usage;
  if (!u || u.pct === null) return false;
  const now = usageNow(u);
  const pct = Math.min(100, Math.max(0, now.pct));
  const nextIn = u.nextIn > 0 ? u.nextIn : 0;
  panel.status.textContent = `${u.points}  丨${pct}%\n`
    + `${u.latency}ms`
    + (nextIn ? ` 丨 ${fmtDur(now.left)}  (每 ${fmtDur(nextIn)} 回升 1%)` : "");
  panel.status.style.color = "#7fd18a";
  panel.status.style.whiteSpace = "pre-line";
  panel.status.title =
    `接口原文：usage.percent = ${u.pct}（这个数就是"剩余"）\n`
    + (nextIn
      ? `回升周期：${Math.round(nextIn)} 秒 = ${fmtDur(nextIn)} 回升 1%\n`
        + `本周期从：${new Date(u.cycleFrom ?? u.at).toLocaleTimeString()} 开始（这段时间里已跨过 ${now.cycles} 个回升点）\n`
      : "")
    + `上次查询：${new Date(u.at).toLocaleTimeString()}`;
  return true;
}

// 每秒重画一次（倒计时自己走），超过 5 分钟就悄悄重新问一次
function startUsageWatch(node, panel) {
  if (node.nai_usage_timer) clearInterval(node.nai_usage_timer);   // 先清旧的，别留僵尸定时器
  const tick = () => {
    const u = node.nai_usage;
    if (!u) return;
    // ① 先重画：倒计时是本地算的，查服务器成不成功都不该影响它
    const painted = paintUsage(node, panel);
    // 排障用：每 60 拍（60 秒）给 ComfyUI 日志报一行，看倒计时到底有没有在走
    node.nai_tick_n = (node.nai_tick_n || 0) + 1;
    if (USAGE_DEBUG && node.nai_tick_n % 60 === 0) {
      const now2 = usageNow(u);
      _log(`[NAI 快捷出图] 额度心跳 #${node.nai_tick_n}｜paint=${painted}`
        + `｜接口 pct=${u.pct} 周期=${Math.round(u.nextIn)}秒`
        + `｜本周期已走 ${Math.round((Date.now() - (u.cycleFrom ?? u.at)) / 1000)} 秒`
        + `（跨过 ${now2.cycles} 个回升点）`
        + `｜面板="${String(panel.status.textContent).replace(/\n/g, " ⏎ ")}"`);
    }
    // ② 再去考虑要不要刷新数据（失败就算了，下一拍再说）
    if (Date.now() - u.at > USAGE_REFRESH_MS) {
      fetchAccount(node, panel, true).catch(() => {});
    }
  };
  node.nai_usage_timer = setInterval(() => {
    // 任何意外都只跳过这一拍 —— 以前这里一抛错，定时器就静默死掉，数字永久冻住
    try { tick(); } catch (e) {
      console.warn("[NAI 快捷出图] 额度刷新这一拍出错（已跳过）：", e);
      if (USAGE_DEBUG) _log(`[NAI 快捷出图] 额度心跳这一拍抛错：${e}`);
    }
  }, USAGE_TICK_MS);
  // 浏览器会给后台标签页的定时器降频，切回来立刻补画一次
  if (!node.nai_visibility_hooked) {
    node.nai_visibility_hooked = true;
    try {
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          try { paintUsage(node, panel); } catch (e) { /* 忽略 */ }
        }
      });
    } catch (e) { /* 打桩环境没有 document.hidden */ }
  }
}

async function fetchAccount(node, panel, silent) {
  const token = (wv(node, "token")?.value || "").trim();
  if (!token) {
    node.nai_opus = undefined;
    node.nai_usage = null;
    panel.status.textContent = "令牌未填写";
    panel.status.style.color = "#9a9a9a";
    refreshEstimate(node, panel);
    return false;
  }
  if (!silent) {
    panel.status.textContent = "正在测试连接…";
    panel.status.style.color = "#e6c34a";
  }
  try {
    // 复用官方节点注册的后端路由（只读，不消耗积分）
    const r = await postJSON("/nai_cloud/check", {
      token,
      proxy: wv(node, "proxy")?.value || "",
    });
    if (r.ok) {
      node.nai_opus = !!r.opus;
      node.nai_balance = typeof r.anlas === "number" ? r.anlas : Infinity;
      // 只显示两行（多的都不要）：
      //   点数       = Anlas 余额（无限档显示 ∞）
      //   剩余用量%  = 接口给的 usage.percent 原样显示（它本身就是"剩余"）
      const points = r.anlas_unlimited ? "∞"
        : (typeof r.anlas === "number" ? String(r.anlas) : "?");
      // 关键：百分比没变时保留原来的周期起点（mergeUsage 里做的），
      // 否则每 5 分钟重查一次就把倒计时清零，那个 +1% 永远等不到
      node.nai_usage = mergeUsage(node.nai_usage, {
        pct: typeof r.usage_percent === "number" ? r.usage_percent : null,
        nextIn: typeof r.usage_next_in === "number" ? r.usage_next_in : 0,
      }, points, r.latency_ms);
      // 排障：把接口这次给的原值记下来（看服务器是不是每次都回同一个数）
      if (USAGE_DEBUG) {
        _log(`[NAI 快捷出图] 查到额度（${silent ? "定期" : "手动"}）`
          + `｜percent=${r.usage_percent} nextIn=${r.usage_next_in} 延迟=${r.latency_ms}ms`);
      }
      node.nai_usage_timer_at = Date.now();
      if (!paintUsage(node, panel)) {
        // 接口没给剩余额度（非 Opus 之类）：还是两行，但没有"剩余"这一栏
        panel.status.textContent = `${points}  ?\n${r.latency_ms}ms`;
        panel.status.style.color = "#7fd18a";
        panel.status.style.whiteSpace = "pre-line";
      }
      startUsageWatch(node, panel);
      refreshEstimate(node, panel);
      return true;
    }
    node.nai_opus = undefined;
    // 静默的定期查询失败（网络抖动、代理抖）不该把倒计时清掉：
    // 上次拿到的数据还能继续本地推算，下一拍再查就行。手动查（silent=false）才清并报错。
    if (!silent) {
      node.nai_usage = null;
      // 接口回了话但说不行（令牌失效、余额不足…）→ 照原话说；连不上 → 短提示
      panel.status.textContent = r.error ? `✗ ${r.error}` : "网络不佳，请重试。";
      panel.status.style.color = "#ff8080";
    }
  } catch (e) {
    node.nai_opus = undefined;
    if (!silent) {
      node.nai_usage = null;
      // 进 catch 的就是连不上/超时这类网络问题 —— 只说一句短的，别把一长串异常糊上去
      panel.status.textContent = "网络不佳，请重试。";
      panel.status.style.color = "#ff8080";
    }
  }
  refreshEstimate(node, panel);
  return false;
}

// 「测试连接」按钮走这条（silent=false 才会显示"正在测试连接…"）
async function checkToken(node, panel) {
  return fetchAccount(node, panel, false);
}


// 老工作流里已经有那个多出来的 upload 值时，载入后它会顶到 ref_type 上（值变成 "image"）。
// 固定选项的下拉框里没有的值一律退回控件自己的默认值，不然一点开始就报 Value not in list。
// 参考图不在名单里 —— 它是 input 目录的实时列表，文件被删掉时不该悄悄换成别的图。
const ENUM_WIDGETS = ["ref_type", "size_tier", "size_direction", "model"];

function clampComboValues(node) {
  for (const w of node.widgets ?? []) {
    if (w.name === "upload") w.serialize = false;
    if (!ENUM_WIDGETS.includes(w.name)) continue;
    const list = w.options?.values;
    if (!Array.isArray(list) || !list.length || list.includes(w.value)) continue;
    w.value = w.naiq_default !== undefined && list.includes(w.naiq_default) ? w.naiq_default : list[0];
  }
}

// ==================== 快捷词库 ====================
// 常用词存成词片，点一下插到"你最后用鼠标点过的位置"。
// 词库是全局一份（ComfyUI/user/default/nai_quick_snippets.json），所有工作流共用。
const SNIPPETS_API = "/nai_quick/snippets";

// 记住"最后点过的输入框 + 光标位置"。点词片时焦点会离开输入框，
// 不提前记住的话，插入位置就丢了（会插到末尾）。
// 记住"最后一个动过的光标在哪"。正/负面框一开始就有，角色卡的文字框是后来才建的，
// 所以做成一个可复用的挂钩函数：谁建了新的提示词框，谁就调它挂一下。
function rememberCaret(node, el) {
  if (!el || el.nai_caret_hooked) return;
  el.nai_caret_hooked = true;
  if (!node.nai_caret) node.nai_caret = { target: null, start: 0, end: 0 };
  const remember = () => {
    const v = String(el.value ?? "");
    node.nai_caret = {
      target: el,
      start: Number.isFinite(el.selectionStart) ? el.selectionStart : v.length,
      end: Number.isFinite(el.selectionEnd) ? el.selectionEnd : v.length,
    };
  };
  el.addEventListener("focus", remember);
  el.addEventListener("click", remember);
  // 用 pointerdown 记：真浏览器里"点进框"是 pointerdown → 放光标 → 我在别处的 click 处理，
  // 挂在 pointerup 上的话，点「词」那一刻光标还没记进这个框，词就插到别处去了
  el.addEventListener("pointerdown", remember);
  el.addEventListener("keyup", remember);
  el.addEventListener("blur", remember);
}

function trackCaret(node) {
  for (const name of ["positive", "negative"]) {
    rememberCaret(node, wv(node, name)?.element);
  }
}

// 把词插到光标处，前后自动补英文逗号（已经是逗号就不重复补）
function insertSnippet(node, text) {
  const caret = node.nai_caret || {};
  const el = caret.target || wv(node, "positive")?.element;
  if (!el) return false;
  const value = String(el.value ?? "");
  // 光标没落在这个框里过（比如角色卡的文字框还没点进去）→ 插到末尾；
  // 插开头会把已经写好的词挤到后面，直觉上更差
  const sameBox = caret.target === el;
  const start = sameBox ? Math.min(Math.max(caret.start ?? value.length, 0), value.length) : value.length;
  const end = sameBox ? Math.min(Math.max(caret.end ?? start, start), value.length) : value.length;
  const before = value.slice(0, start);
  const after = value.slice(end);
  const piece = String(text).trim().replace(/^,+\s*/, "").replace(/\s*,+$/, "");
  if (!piece) return false;
  // 前后自动补英文逗号，同时避免出现 ",," 或双空格
  let prefix = "";
  if (before.trim()) {
    if (!/,\s*$/.test(before)) prefix = ", ";
    else if (!/,\s+$/.test(before)) prefix = " ";      // 已有逗号但没空格
  }
  let suffix = "";
  if (!after.trim()) suffix = ", ";                    // 插在末尾：后面也补一个，接着写就行
  else if (!/^\s*,/.test(after)) suffix = /^\s/.test(after) ? "," : ", ";
  const inserted = prefix + piece + suffix;

  // 视线别跟着跳：给 textarea 赋 value 会把光标甩到末尾，后面 focus + 设置光标
  // 又会让浏览器"滚动到光标可见"，结果框就自己滚到底了。记下插入前的滚动位置，插完还原。
  const prevScrollTop = Number.isFinite(el.scrollTop) ? el.scrollTop : null;

  // 走 execCommand('insertText') —— 插词也能被 Ctrl+Z 撤销（跟两个清理按钮同一套）
  replaceRange(el, value, start, end, inserted);
  if (el.value !== before + inserted + after) el.value = before + inserted + after;
  // 同步给控件本身 + 通知前端（DOM 文本框是靠 input 事件回写 value 的）
  const w = node.widgets?.find((x) => x.element === el);
  if (w) w.value = el.value;
  // 角色卡的文字框不是控件：插完让它自己把值收进角色数据（否则出图还是旧词）
  if (typeof el.nai_on_insert === "function") el.nai_on_insert(el.value);
  const pos = before.length + inserted.length;
  node.nai_caret = { target: el, start: pos, end: pos };
  if (typeof el.focus === "function") el.focus();
  if (typeof el.setSelectionRange === "function") el.setSelectionRange(pos, pos);

  if (prevScrollTop !== null) {
    const restore = () => {
      try { el.scrollTop = prevScrollTop; } catch (e) { /* 忽略 */ }
    };
    restore();
    // 前端可能在这之后才重排（改高度），所以下一帧再还原一次
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(restore);
    if (typeof setTimeout === "function") setTimeout(restore, 0);
  }

  if (w) node.onWidgetChanged?.(w.name, el.value, undefined, w);
  return true;
}

// ------------------------------------------------- 「清人物 / 清动作」：一套分块规则
/* 用户的写法固定是三块（中间空行隔开）：
     人物名
     （空行）
     画师串
     （空行）
     动作场景（1girl / 1boy 这些人数标签也在这块里）
   所以两个按钮都按**块**来清，不去动块里面任何一个字：

     清人物 = 清掉「第一个画师词所在块」之前的所有内容（画师那块的原样保留），
              清完在开头补两个空行、光标停在第一行，粘上人物名结构就正好了。
     清动作 = 清掉「最后一个画师词所在块」之后的所有内容，
              保留「人物块 + 空行 + 画师块 + 空行」，光标停在动作场景原来的位置。

   「画师词」按顺序认（命中就停）：
     ① NAI 写法 `::artist:名字::`（前面的权重 `0.75::` 也算这一段，见下）
     ② `artist:名字`
     ③ Anima 写法 `@名字`
   权重前缀很重要：`0.75::artist:x::` 里的 `0.75::` 在 `artist:` 前面，
   只按 `artist:` 切会留下一个没头没尾的 `0.75::`，提示词直接坏掉。
   所以起点取"往前最近的一个分隔符（逗号/换行/开头）或权重开头"。

   数据依据（2026-09-27，用户自己的 546 条真实提示词）：
     · 546/546 含 `artist:`，能定位到画师词
     · 546/546 第一个画师词之前**没有** `1girl`/`2boy` 这类人数标签 → 清人物不会误删人数标签
     · 546/546 都用空行分块
   单块结构（人物和场景挤在同一块，没有空行）退回"按递增法切"，见 splitFallback。 */

// 画师词：NAI 的 `::artist:名字::`（前面可能带权重 `0.75::`）/ `artist::名字`，Anima 的 `@名字`。
// 分开两步找，比一条大正则可靠：先只找"词本身"，`@名字` 那种把前面的分隔符也吃进来的情况
// 再单独把起点收回词首（一条正则里同时兼顾两种写法，会让匹配从 `::` 的第二个冒号开始，
// 起点就偏进 `::artist:` 里面了 —— 这个坑踩过一次）。
const ARTIST_TAG_RE = /::\s*artist\s*:[^:]*::|(?:[^\w]|^)artist\s*::\s*[^,\n]+|(?:^|[\s,:])@[A-Za-z0-9_][A-Za-z0-9_\- ]*/i;
// 权重前缀写在"匹配前面那一段"的结尾：`0.75::artist:x::` 里 `artist` 前面的匹配是从
// `::` 开始的，所以这里只要认出结尾的 `0.75` 就行（冒号已经被 `::` 那条匹配吃掉了）
const ARTIST_WEIGHT_RE = /(?:^|[\s,])([-\d.]+)$/;

// 按空行切块；每块带上行首偏移（缩进也算进块里，方便还原原文）
function splitPromptBlocks(text) {
  const src = String(text ?? "");
  const blocks = [];
  const re = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
  let m;
  while ((m = re.exec(src))) {
    let start = m.index;
    while (start > 0 && (src[start - 1] === " " || src[start - 1] === "\t")) start--;
    blocks.push({ start, end: m.index + m[0].length, body: m[0] });
  }
  return blocks;
}

// 找一块里第一个画师词的起点（整段文字里的偏移），权重前缀也算进去
function artistStartIn(block, base) {
  const body = String(block?.body ?? "");
  const m = ARTIST_TAG_RE.exec(body);
  if (!m) return null;
  let at = m.index;
  if (!/artist/i.test(body.slice(at, at + 14))) {
    // `@名字`：正则把前面的分隔符一起吃了，起点收回词首
    while (at < m.index + m[0].length && /[\s,:]/.test(body[at])) at++;
  }
  const w = ARTIST_WEIGHT_RE.exec(body.slice(0, at));     // `0.75::artist:x::` 里的 `0.75::`
  if (w) at -= w[1].length;
  while (at > 0 && /[\s,]/.test(body[at - 1])) at--;      // 分隔符（逗号/空格）不算内容
  return base + at;
}

// 这块里有几个画师词
function countArtists(body) {
  const re = new RegExp(ARTIST_TAG_RE.source, "gi");
  let n = 0;
  while (re.exec(String(body ?? ""))) n++;
  return n;
}

// cut = 从哪个偏移开始清；insert = 清完之后补什么（清人物要补两个空行）
// how = 按哪条规则认出来的；artists = 认到几个画师词
function planClear(text, which) {
  const src = String(text ?? "");
  const blocks = splitPromptBlocks(src);
  const artistAt = blocks.map((b) => artistStartIn(b, b.start));
  const artists = blocks.reduce((n, b) => n + countArtists(b.body), 0);

  if (artistAt.some((v) => v !== null)) {
    if (which === "person") {
      const first = artistAt.findIndex((v) => v !== null);
      const at = artistAt[first];
      // 画师串前面通常留一个逗号/空行当分隔（那是分隔符，不算内容）。
      // 清完之后开头补三个换行 = 粘上人物名后，人物名下面空两行再是画师串。
      if (at <= 0) return { cut: at, insert: "", how: "artist-first", artists };
      return { cut: at, insert: blocks[first].start > 0 ? "\n\n\n" : "", how: "artist", artists, artistAt: at };
    }
    const last = blocks.map((b, i) => (artistAt[i] !== null ? i : -1)).filter((i) => i >= 0).pop();
    const next = blocks.find((b) => b.start > blocks[last].start);
    if (next) return { cut: next.start, insert: "", how: "artist", artists };
    return { cut: src.length, insert: "", how: "artist-tail", artists };
  }

  // 没有画师词：块数够就按递增法（人物块 → 画师块 → 动作块 顺序固定），
  // 人物块本来就跟后面隔着空行，所以只删掉它、不补空行（块数比"里面写了什么"可靠）
  if (blocks.length >= 2) {
    return which === "person"
      ? { cut: blocks[0].end, insert: "", how: "blocks", artists, blocks: blocks.length }
      : { cut: blocks[blocks.length - 1].start, insert: "", how: "blank", artists };
  }
  return { cut: which === "person" ? 0 : src.length, insert: "", how: "none", artists };
}

// 把这段改动写进框里。
//
// ⚠️ 2026-09-27 修：以前用 setRangeText，注释里写着"进撤销栈、Ctrl+Z 能撤回"——**是错的**。
// 离线实验（预览-撤销四种改法.html）实测：Chrome 里 setRangeText 直接改值，**不进原生撤销栈**，
// execCommand('undo') 返回 false，Ctrl+Z 什么都没撤回来（用户实测也是"无效"）。
// 正确做法：先选中要替换的范围，再用 execCommand('insertText') 写进去 —— 它走浏览器自己的
// 编辑管线，进撤销栈，Ctrl+Z 能完整撤回（同一个实验里验证过）。
// execCommand 是被标记废弃的老 API，但所有浏览器都还在支持；万一不可用就退回 setRangeText
// （值照样改对，只是撤销不了）。
function replaceRange(el, text, start, end, insert) {
  const ok = (() => {
    try {
      if (typeof el.focus === "function") el.focus();
      if (typeof el.setSelectionRange !== "function") return false;
      el.setSelectionRange(start, end);
      const doc = el.ownerDocument ?? (typeof document !== "undefined" ? document : null);
      if (typeof doc?.execCommand !== "function") return false;
      // 空字符串也要调用：这样"删掉一段"也是一个可撤销的编辑
      return doc.execCommand("insertText", false, String(insert ?? "")) !== false;
    } catch (e) {
      return false;
    }
  })();
  if (!ok) {
    if (typeof el.setRangeText === "function") {
      el.setRangeText(insert, start, end, "end");
    } else {
      el.value = text.slice(0, start) + insert + text.slice(end);
      const pos = start + insert.length;
      el.setSelectionRange?.(pos, pos);
    }
  }
  // 这两种改法都不会自己触发 input —— 不补这一下，控件值还是旧的，出图会用旧词
  try { el.dispatchEvent?.(new Event("input", { bubbles: true })); } catch (e) { /* 忽略 */ }
}

// 清人物：画师词之前全清，开头补两个空行，光标放第一行（粘上人物名就是三块结构）
function clearBeforeArtists(node) {
  const el = wv(node, "positive")?.element;
  if (!el || typeof el.value !== "string") return { ok: false, msg: "拿不到提示词框" };
  const text = el.value;
  const info = planClear(text, "person");
  if (info.how === "none" || info.cut <= 0) {
    try { el.focus?.(); } catch (e) { /* 忽略 */ }
    return { ok: false, ...info, msg: "画师词之前本来就没内容" };
  }
  try { el.focus?.(); } catch (e) { /* 忽略 */ }
  const removed = text.slice(0, info.cut).trim().length;
  replaceRange(el, text, 0, info.cut, info.insert || "");
  try { el.setSelectionRange?.(0, 0); el.scrollTop = 0; } catch (e) { /* 忽略 */ }
  return {
    ok: true, ...info, removed,
    msg: info.how === "blocks"
      ? `已清空画师词之前的内容（没有画师词，按递增法切的三块，删了 ${removed} 字）`
      : `已清空画师词之前的内容（识别到 ${info.artists} 个画师词，删了 ${removed} 字）`,
  };
}

// 清动作：画师词之后全清（与上一版行为一致，只是换成同一套分块器）
function clearSceneAfterArtists(node) {
  const el = wv(node, "positive")?.element;
  if (!el || typeof el.value !== "string") return { ok: false, msg: "拿不到提示词框" };
  const text = el.value;
  const info = planClear(text, "scene");
  if (info.cut >= text.length) {
    try { el.focus?.(); } catch (e) { /* 忽略 */ }
    return {
      ok: false, ...info,
      msg: info.how === "artist-tail" ? "画师词后面本来就没内容"
        : info.how === "blocks" ? "只有一块，没找到可分的地方"
          : "没找到画师词，也没找到空行",
    };
  }
  try { el.focus?.(); } catch (e) { /* 忽略 */ }
  const removed = text.length - info.cut;
  replaceRange(el, text, info.cut, text.length, "");
  try { el.scrollTop = el.scrollHeight; } catch (e) { /* 忽略 */ }   // 光标在末尾，滚到底看得见
  return {
    ok: true, ...info, removed,
    msg: (info.how === "artist" || info.how === "artist-tail")
      ? `已清空画师词之后的场景（识别到 ${info.artists} 个画师词，删了 ${removed} 字）`
      : info.how === "blocks"
        ? `已清空动作场景（没有画师词，按递增法切的三块，删了 ${removed} 字）`
        : `已清空最后一段（没找到画师词，按最后一个空行切的，删了 ${removed} 字）`,
  };
}

function setupSnippets(node) {
  trackCaret(node);
  const state = {
    items: [],
    mode: "view",                  // view / add / edit / delete
    editing: null,                 // 「改」模式下正在改第几条
    selected: new Set(),
    open: !!node.properties?.nai_snippets_open,
  };

  // 词库框是「浮层」：挂在页面 body 上、fixed 定位，从箭头那里往右下方展开。
  // 不进节点的控件流 —— 那样会占高度、还会跑到横竖方按钮下面去。
  const wrap = document.createElement("div");
  wrap.style.cssText =
    "position:fixed;z-index:10000;display:none;flex-direction:column;gap:5px;" +
    "width:462px;max-height:280px;overflow:auto;padding:6px 7px;border-radius:8px;" +
    "background:#232a36;border:1px solid rgba(140,180,255,.4);" +
    "box-shadow:0 10px 28px rgba(0,0,0,.5)";

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:6px;align-items:center";
  wrap.append(bar);

  const mkBtn = (label) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "font:11px sans-serif;padding:2px 10px;cursor:pointer;border-radius:5px;" +
      "background:transparent;border:1px solid rgba(255,255,255,.22);color:var(--input-text,#ddd)";
    return b;
  };
  const btnAdd = mkBtn("加");
  const btnDel = mkBtn("减");
  const btnEdit = mkBtn("改");
  const btnConfirmDelete = mkBtn("删");
  btnConfirmDelete.style.display = "none";
  const btnExpand = mkBtn("展开写回");
  bar.append(btnAdd, btnDel, btnEdit, btnConfirmDelete, btnExpand);

  const hint = document.createElement("span");
  hint.style.cssText = "font:11px sans-serif;opacity:.6;margin-left:auto";
  bar.append(hint);

  // 加：两行输入
  const form = document.createElement("div");
  form.style.cssText = "display:none;flex-direction:column;gap:4px";
  const nameInput = document.createElement("input");
  nameInput.placeholder = "外显名：A";
  const textInput = document.createElement("input");
  textInput.placeholder = "写入词：xxxxx";
  const formRow = document.createElement("div");
  formRow.style.cssText = "display:flex;gap:6px";
  const btnSave = mkBtn("保存");
  const btnCancel = mkBtn("取消");
  for (const el of [nameInput, textInput]) {
    el.value = "";
    el.style.cssText = "flex:1;font:11px sans-serif;padding:2px 6px;background:rgba(0,0,0,.25);" +
      "border:1px solid rgba(255,255,255,.18);border-radius:4px;color:var(--input-text,#ddd)";
  }
  formRow.append(btnSave, btnCancel);
  form.append(nameInput, textInput, formRow);
  wrap.append(form);

  const chips = document.createElement("div");
  chips.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;max-height:64px;overflow-y:auto";
  wrap.append(chips);

  function render() {
    chips.replaceChildren();
    const editing = state.mode === "edit" ? state.editing : null;
    state.items.forEach((item, idx) => {
      const c = document.createElement("button");
      c.textContent = item.name;
      const on = state.selected.has(item.name);
      const isEditing = editing === idx;
      // 减/改模式下词片要看起来"能点"：减是橙色、改是蓝色、正在改的那个高亮
      const bg = isEditing ? "rgba(120,180,255,.5)"
        : (on ? "rgba(255,140,80,.35)"
          : (state.mode === "edit" ? "rgba(80,160,255,.26)" : "rgba(80,160,255,.16)"));
      const border = isEditing ? "#9cc6ff" : (on ? "#ff9a5c" : "rgba(80,160,255,.45)");
      c.style.cssText =
        "font:11px sans-serif;padding:2px 9px;cursor:pointer;border-radius:10px;" +
        `background:${bg};border:1px solid ${border};color:var(--input-text,#ddd)`;
      c.addEventListener("click", () => {
        if (state.mode === "add") return;
        if (state.mode === "delete") {
          if (state.selected.has(item.name)) state.selected.delete(item.name);
          else state.selected.add(item.name);
          render();
          return;
        }
        if (state.mode === "edit") {
          // 点哪个就把它填进上面的表单，保存时原地更新（不换位置、不改条数）
          state.editing = idx;
          nameInput.value = item.name;
          textInput.value = item.text;
          render();
          return;
        }
        // 插进提示词框的是【外显名】（例如 V5）；真正发给 NovelAI 时由服务端换成实际词
        insertSnippet(node, item.name);
      });
      chips.append(c);
    });
    if (!state.items.length) {
      const empty = document.createElement("span");
      empty.textContent = "（还没有词，点「加」新建）";
      empty.style.cssText = "font:11px sans-serif;opacity:.55";
      chips.append(empty);
    }
    btnConfirmDelete.style.display = state.mode === "delete" ? "" : "none";
    form.style.display = (state.mode === "add" || editing !== null) ? "flex" : "none";
    hint.textContent = state.mode === "delete"
      ? `选中 ${state.selected.size} 个，点「删」删除`
      : (state.mode === "add" ? "填名字和词，保存"
        : (state.mode === "edit"
          ? (editing === null ? "点一个词来修改" : "改好后点保存（原地更新）")
          : "点词插入到光标处"));
  }

  async function persist() {
    try {
      const r = await fetch(SNIPPETS_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: state.items }),
      });
      const data = await r.json();
      if (data?.items) state.items = data.items;
    } catch (e) {
      console.warn("[NAI 快捷出图] 快捷词库保存失败：", e);
    }
    render();
  }

  btnAdd.addEventListener("click", () => {
    state.mode = state.mode === "add" ? "view" : "add";
    state.editing = null;
    nameInput.value = "";
    textInput.value = "";
    render();
  });
  btnEdit.addEventListener("click", () => {
    // 和「减」一个逻辑：点一下进入可点状态，再点一下退出
    state.mode = state.mode === "edit" ? "view" : "edit";
    state.editing = null;
    nameInput.value = "";
    textInput.value = "";
    render();
  });
  btnDel.addEventListener("click", () => {
    state.mode = state.mode === "delete" ? "view" : "delete";
    state.editing = null;
    state.selected.clear();
    render();
  });
  btnCancel.addEventListener("click", () => {
    state.mode = "view";
    state.editing = null;
    render();
  });
  btnSave.addEventListener("click", () => {
    const name = String(nameInput.value || "").trim();
    const text = String(textInput.value || "").trim();
    if (!name || !text) {
      hint.textContent = "名字和词都要填";
      return;
    }
    // 名字里有逗号就没法整段匹配（提示词是按逗号切段的），也会和引号转义打架
    if (/[,\n"]/.test(name)) {
      hint.textContent = "名字里不能有逗号、换行或引号";
      return;
    }
    const editing = state.mode === "edit" ? state.editing : null;
    // 重名检查要跳过"正在改的那一条"自己
    const dup = state.items.some((it, i) => it.name === name && i !== editing);
    if (dup) {
      hint.textContent = "已经有同名的词了";
      return;
    }
    if (editing !== null && state.items[editing]) {
      state.items[editing] = { name, text };     // 原地更新，位置和条数都不变
    } else {
      state.items.push({ name, text });
    }
    state.mode = "view";
    state.editing = null;
    persist();
  });
  btnConfirmDelete.addEventListener("click", () => {
    const n = state.selected.size;
    if (!n) {
      hint.textContent = "先点几个词";
      return;
    }
    // 删之前问一次，防手滑
    const ok = typeof window.confirm !== "function" || window.confirm(`确定删除选中的 ${n} 个快捷词？`);
    if (!ok) return;
    state.items = state.items.filter((it) => !state.selected.has(it.name));
    state.selected.clear();
    state.mode = "view";
    persist();
  });

  // 展开写回：把提示词框里的别名换成实际词（要分享工作流给别人时点一下，
  // 别人没有你的词库也能发出同样的词）
  btnExpand.addEventListener("click", async () => {
    let changed = 0;
    for (const name of ["positive", "negative"]) {
      const w = wv(node, name);
      const el = w?.element;
      if (!el) continue;
      const value = String(el.value ?? "");
      if (!value.trim()) continue;
      try {
        const r = await postJSON("/nai_quick/expand", { text: value });
        if (r?.ok && typeof r.text === "string" && r.text !== value) {
          el.value = r.text;
          w.value = r.text;
          try { el.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) { /* 忽略 */ }
          changed += 1;
          node.onWidgetChanged?.(name, r.text, value, w);
        }
      } catch (e) {
        console.warn("[NAI 快捷出图] 展开失败：", e);
      }
    }
    hint.textContent = changed ? `已展开写回 ${changed} 个提示词框` : "没有需要展开的别名";
  });

  // 浮层挂到页面 body 上（这样不受节点自身的定位/裁剪影响，也不会挤到控件流里）
  try {
    (document.body ?? document.documentElement)?.appendChild?.(wrap);
  } catch (e) {
    console.warn("[NAI 快捷出图] 快捷词浮层挂载失败：", e);
  }
  node.nai_snippet_popover = wrap;      // 方便调试/测试拿到这个浮层

  // 入口：正面提示词框右上角的一个小胶囊（词 | 角），浮在上面不占布局高度。
  // 两个页签共用一个淡色底框，配色跟节点一致，不扎眼。
  const arrow = document.createElement("div");
  arrow.style.cssText =
    "position:absolute;right:8px;top:2px;z-index:9;display:flex;flex-direction:column;" +
    "align-items:stretch;font:11px sans-serif;user-select:none;white-space:nowrap;border-radius:5px;" +
    "background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.22)";
  const mkTab = (label) => {
    const s = document.createElement("span");
    s.textContent = label;
    s.style.cssText =
      "padding:1px 7px;cursor:pointer;border-radius:4px;text-align:center;" +
      "color:rgba(255,255,255,.78)";
    // 按下这一下也要拦：不然点胶囊等于在画布上按了下去（会顺手拖一下节点）
    s.addEventListener("pointerdown", (ev) => {
      ev?.stopPropagation?.();
      ev?.preventDefault?.();     // 不抢焦点、不触发选字
    });
    s.addEventListener("mousedown", (ev) => { ev?.stopPropagation?.(); ev?.preventDefault?.(); });
    return s;
  };
  // 第一行：两个页签（词 / 角）
  const row1 = document.createElement("div");
  row1.style.cssText = "display:flex;align-items:center";
  const row2 = document.createElement("div");
  row2.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;" +
    "border-top:1px solid rgba(255,255,255,.10)";

  const tabWords = mkTab("词");
  const tabChars = mkTab("角");
  const tabSep = mkTab("");
  tabSep.style.cssText = "width:1px;height:10px;padding:0;background:rgba(255,255,255,.14)";
  row1.append(tabWords, tabSep, tabChars);

  // 第二行：两个清理动作
  const tabClearPerson = mkTab("清人物");
  tabClearPerson.title = "清掉第一个画师词之前的内容（人物名），开头留两个空行、光标放第一行；"
    + "粘上人物名就是「人物 / 画师 / 场景」三块结构（Ctrl+Z 可撤销）";
  const tabClearScene = mkTab("清动作");
  tabClearScene.title = "把画师词之后的动作场景清掉，光标停在那里，直接 Ctrl+V 粘贴（Ctrl+Z 可撤销）";
  row2.append(tabClearPerson, tabClearScene);

  // 按完闪一下反馈，1.8 秒后复原（两个按钮共用同一套写法）
  const painter = (btn, idle) => (msg) => {
    btn.textContent = msg;
    btn.style.color = "rgba(255,255,255,.92)";
    clearTimeout(btn._t);
    btn._t = setTimeout(() => {
      btn.textContent = idle;
      btn.style.color = "rgba(255,255,255,.78)";
    }, 1800);
  };
  const paintPerson = painter(tabClearPerson, "清人物");
  const paintScene = painter(tabClearScene, "清动作");
  const wire = (btn, fn, paint, label) => {
    btn.addEventListener("click", (ev) => {
      ev?.stopPropagation?.();
      const r = fn(node);
      btn.title = r.msg + "\n（Ctrl+Z 可撤销）";
      paint(r.ok ? "✓ 已清" : "没什么可清");
      if (node.nai_panel?.est && !r.ok) node.nai_panel.est.textContent += `\n${label}：` + r.msg;
    });
  };
  wire(tabClearPerson, clearBeforeArtists, paintPerson, "清人物");
  wire(tabClearScene, clearSceneAfterArtists, paintScene, "清动作");
  node.nai_clear_before = () => clearBeforeArtists(node);
  node.nai_clear_scene = () => clearSceneAfterArtists(node);
  arrow.append(row1, row2);
  const paintTabs = () => {
    const on = ";background:rgba(255,255,255,.13);color:rgba(255,255,255,.88)";
    const off = ";color:rgba(255,255,255,.78)";
    tabWords.style.cssText = "padding:1px 7px;cursor:pointer;border-radius:4px;text-align:center"
      + (state.open ? on : off);
    if (typeof node.nai_paint_chars_tab === "function") node.nai_paint_chars_tab();
  };
  node.nai_pill = arrow;
  node.nai_pill_tab_chars = tabChars;
  node.nai_pill_clear_person = tabClearPerson;
  node.nai_pill_clear_scene = tabClearScene;
  node.nai_refresh_tabs = paintTabs;

  // 从箭头那里往右展开；右边放不下就整体往左收，别跑到屏幕外
  const placePopover = () => {
    const rect = arrow.getBoundingClientRect?.();
    if (!rect) return;
    const width = 462;
    const viewport = Number(window.innerWidth) || 1920;
    let left = Number(rect.left) || 0;
    if (left + width > viewport - 10) left = Math.max(10, viewport - 10 - width);
    wrap.style.left = `${Math.round(left)}px`;
    wrap.style.top = `${Math.round((Number(rect.bottom) || 0) + 6)}px`;
  };

  // 点浮层/箭头以外的地方、或按 Esc 就收起。
  // 监听只在展开期间挂上（收起就摘掉）—— 每个节点都常驻一个全局监听会互相干扰、也漏。
  const onDocDown = (ev) => {
    const t = ev?.target;
    const inside = (el) => el && (el === t || (typeof el.contains === "function" && el.contains(t)));
    if (inside(wrap) || inside(arrow)) return;
    setOpen(false);
  };
  const onKeyDown = (ev) => { if (ev?.key === "Escape") setOpen(false); };
  const onResize = () => placePopover();

  const setOpen = (open) => {
    state.open = open;
    paintTabs();
    node.nai_refresh_tabs?.();
    node.properties = node.properties || {};
    node.properties.nai_snippets_open = open;
    if (open) {
      if (node.nai_chars_close) node.nai_chars_close();     // 两个浮层只开一个
      placePopover();
      wrap.style.display = "flex";
      document.addEventListener?.("mousedown", onDocDown);
      document.addEventListener?.("keydown", onKeyDown);
      window.addEventListener?.("resize", onResize);
    } else {
      wrap.style.display = "none";
      document.removeEventListener?.("mousedown", onDocDown);
      document.removeEventListener?.("keydown", onKeyDown);
      window.removeEventListener?.("resize", onResize);
    }
  };
  node.nai_snippets_close = () => setOpen(false);
  tabWords.addEventListener("click", () => setOpen(!state.open));

  // 把箭头挂到正面提示词框那一层的右上角。
  // 注意：只有当那一层是 static 时才改成 relative —— 它本来就可能是 absolute
  // （前端自己定位用的），硬改会把整层控件挪走，箭头也就看不见了。
  const attachArrow = () => {
    const el = wv(node, "positive")?.element;
    const host = el?.parentElement;
    if (!host || typeof host.appendChild !== "function") return;
    if (arrow.parentElement === host) return;      // 已经挂好了
    try {
      const cs = window.getComputedStyle?.(host);
      if (!cs || cs.position === "static") host.style.position = "relative";
    } catch (e) { /* 拿不到样式就当 static 处理 */ }
    try { host.appendChild(arrow); } catch (e) { /* 忽略 */ }
  };
  attachArrow();
  node.nai_arrow_attach = attachArrow;      // 重排后手动补挂（也方便测试）
  // 前端重排/重建控件 DOM 时会把箭头冲掉，这里定时补挂（很轻，700ms 一次）
  if (node.nai_arrow_timer) clearInterval(node.nai_arrow_timer);
  node.nai_arrow_timer = setInterval(attachArrow, 700);

  setOpen(state.open);
  render();

  // 给角色卡用：让它能拿到最新的词条列表（角色卡的「词」按钮要列这些词）
  node.nai_snippet_items = () => state.items;

  // 首次拉一遍词库
  fetch(SNIPPETS_API)
    .then((r) => r.json())
    .then((data) => {
      if (Array.isArray(data?.items)) {
        state.items = data.items;
        render();
        node.nai_paint_words?.();   // 角色卡那边的挑词浮层开着的话，跟着刷新
      }
    })
    .catch(() => {});
}

// ==================== 角色卡（Character Prompts）====================
// 每个角色一张卡：只写这个角色的提示词（没有性别字段，写 1boy / 1girl 就自动认），
// 外加一张 9×9 位置地图（V4.5 是 5×5）。
// 数据直接存进已有的隐藏控件 characters（JSON 字符串）→ 不新增控件、不动控件顺序。
const CHAR_GRID = { v45: 5, v5: 9 };   // V4.5 官方限制 5×5；V5 实测确认前先按 9×9
const CHAR_COLORS = ["#7fb3ff", "#ffa860", "#7fe0ad", "#c39bff", "#ff8fc0"];
const CHAR_CELL = 24;                   // 地图格子边长（px）
// 每张卡上的地图都是同一张全域图：自己占的格写自己的号，别人占的格写别人的号，
// 同一个格子被两个人占就两个号并排（撞格由使用者自己决定，这里不拦）。
const charColor = (i) => CHAR_COLORS[i % CHAR_COLORS.length];
const charRgba = (i, a) => {
  const hex = charColor(i).slice(1);
  return `rgba(${parseInt(hex.slice(0, 2), 16)},${parseInt(hex.slice(2, 4), 16)},` +
    `${parseInt(hex.slice(4, 6), 16)},${a})`;
};

// 归一化中心 → 格子下标（0 起）
function charCellOf(v, n) {
  return Math.min(n - 1, Math.max(0, Math.round(Number(v) * n - 0.5)));
}
// 格子下标 → 归一化中心
const charCenterOf = (i, n) => (i + 0.5) / n;

function parseCharValue(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const data = JSON.parse(raw);
      if (Array.isArray(data)) {
        return data.map((it) => (typeof it === "string" ? { prompt: it } : it) || {})
          .filter((it) => it && typeof it === "object")
          .map((it) => ({
            prompt: String(it.prompt ?? ""),
            x: typeof it.x === "number" ? it.x : null,
            y: typeof it.y === "number" ? it.y : null,
          }));
      }
    } catch (e) {
      return [];      // 坏 JSON：当空，别把乱码当提示词
    }
  }
  // 老格式（一行一个角色：提示词 | x,y | 负面词）
  return raw.split("\n").map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const parts = line.replace("｜", "|").split("|").map((s) => s.trim());
      let x = null, y = null;
      if (parts[1]) {
        const xy = parts[1].replace("，", ",").split(",");
        const nx = Number(xy[0]);
        const ny = xy.length > 1 ? Number(xy[1]) : 0.5;
        if (Number.isFinite(nx)) { x = nx; y = Number.isFinite(ny) ? ny : 0.5; }
      }
      return { prompt: parts[0] || "", x, y };
    })
    .filter((it) => it.prompt);
}

function setupCharacters(node) {
  const tab = node.nai_pill_tab_chars;
  const anchor = node.nai_pill;
  if (!tab) return;

  const w = wv(node, "characters");
  let list = parseCharValue(w?.value);
  node.nai_chars_list = () => list;      // 诊断用：看角色列表当前长什么样
  const openState = { open: false };

  // 面板尺寸：读工作流里存的，限制在窗口内
  const PANEL_W = 1000, PANEL_H = 560;
  function readSize() {
    const s = node.properties?.nai_chars_size || {};
    const vw = Number(window.innerWidth) || 1920;
    const vh = Number(window.innerHeight) || 1080;
    const num = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);
    return {
      w: Math.max(420, Math.min(num(s.w, PANEL_W), vw - 20)),
      h: Math.max(240, Math.min(num(s.h, PANEL_H), vh - 20)),
    };
  }
  const readPx = (el, prop) => {
    const rect = el?.getBoundingClientRect?.();
    const fromRect = typeof rect === "object" && rect ? Number(rect[prop === "width" ? "width" : "height"]) : 0;
    const fromStyle = parseFloat(String(el?.style?.[prop] || ""));
    return Math.round(fromStyle || fromRect || 0);
  };
  function saveSize() {
    node.properties = node.properties || {};
    node.properties.nai_chars_size = {
      w: readPx(wrap, "width") || size.w,
      h: readPx(wrap, "height") || size.h,
    };
  }

  // 面板尺寸记在节点上，下次打开还是你调过的大小
  const size = readSize();
  const wrap = document.createElement("div");
  wrap.style.cssText =
    "position:fixed;z-index:10000;display:none;flex-direction:column;gap:6px;" +
    `width:${size.w}px;height:${size.h}px;min-width:420px;min-height:240px;` +
    "resize:both;overflow:hidden;box-sizing:border-box;padding:7px 8px;border-radius:8px;" +
    "background:#232a36;border:1px solid rgba(140,180,255,.4);" +
    "box-shadow:0 10px 28px rgba(0,0,0,.5)";
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;align-items:center;gap:6px;flex:none";
  const btnAdd = document.createElement("button");
  btnAdd.textContent = "+ 添加角色";
  btnAdd.style.cssText =
    "font:11px sans-serif;padding:2px 12px;cursor:pointer;border-radius:5px;" +
    "background:transparent;border:1px solid rgba(255,255,255,.22);color:var(--input-text,#ddd)";
  const hint = document.createElement("span");
  hint.style.cssText = "font:11px sans-serif;opacity:.6;margin-left:auto";
  bar.append(btnAdd, hint);
  wrap.append(bar);
  const tip = document.createElement("div");
  tip.textContent = "格号 = 这个角色的中心点：列号从左数、行号从上数；同一个格子可以放多个人";
  tip.style.cssText = "font:10px sans-serif;opacity:.45;flex:none";
  wrap.append(tip);
  const cards = document.createElement("div");
  cards.style.cssText = "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));" +
    "gap:6px;align-items:start;flex:1 1 auto;min-height:0;overflow:auto";
  wrap.append(cards);

  const gridSize = () => {
    const model = String(wv(node, "model")?.value || "");
    return model.includes("V5") ? CHAR_GRID.v5 : CHAR_GRID.v45;
  };
  // 限制：V4.5 最多 6 个，V5 最多 22 个（官方文档）
  const limit = () => (String(wv(node, "model")?.value || "").includes("V5") ? 22 : 6);

  function writeBack() {
    const clean = list.map((it) => ({
      prompt: it.prompt,
      x: typeof it.x === "number" ? it.x : null,
      y: typeof it.y === "number" ? it.y : null,
    })).filter((it) => it.prompt.trim());
    if (w) {
      w.value = clean.length ? JSON.stringify(clean) : "";
      try { w.element?.dispatchEvent?.(new Event("input", { bubbles: true })); } catch (e) { /* 忽略 */ }
      node.onWidgetChanged?.("characters", w.value, undefined, w);
    }
  }

  const cardMaps = [];      // 每张卡的地图引用（跨卡同步时用）

  // ---- 角色卡上的小挑词浮层：只列词条名，点一下就插进这张卡 ----
  const wordPanel = document.createElement("div");
  wordPanel.style.cssText =
    "position:fixed;z-index:10001;display:none;flex-direction:column;gap:5px;" +
    "width:300px;max-height:220px;overflow:auto;padding:6px 7px;border-radius:8px;" +
    "background:#232a36;border:1px solid rgba(140,180,255,.4);" +
    "box-shadow:0 10px 28px rgba(0,0,0,.5)";
  wordPanel.addEventListener("pointerdown", (ev) => ev?.stopPropagation?.());
  const wordHint = document.createElement("div");
  wordHint.style.cssText = "font:10px sans-serif;opacity:.55;flex:none";
  const wordChips = document.createElement("div");
  wordChips.style.cssText = "display:flex;flex-wrap:wrap;gap:5px";
  wordPanel.append(wordHint, wordChips);

  let wordBox = null;             // 当前这个浮层往哪张卡插
  const closeWords = () => {
    wordBox = null;
    wordPanel.style.display = "none";
    document.removeEventListener?.("mousedown", onWordOutside);
  };
  function onWordOutside(ev) {
    const t = ev?.target;
    const inside = (el) => el && (el === t || (typeof el.contains === "function" && el.contains(t)));
    if (inside(wordPanel) || inside(wordBox)) return;
    closeWords();
  }
  const openWords = (box, btn) => {
    wordBox = box;
    paintWords();
    const r = btn.getBoundingClientRect?.();
    const vw = Number(window.innerWidth) || 1920;
    const vh = Number(window.innerHeight) || 1080;
    const w = 300;
    let left = r ? (Number(r.right) || 0) - w : 10;
    left = Math.max(10, Math.min(left, vw - w - 10));
    let top = r ? (Number(r.bottom) || 0) + 4 : 10;
    top = Math.max(10, Math.min(top, vh - 240));
    wordPanel.style.left = `${Math.round(left)}px`;
    wordPanel.style.top = `${Math.round(top)}px`;
    wordPanel.style.display = "flex";
    document.addEventListener?.("mousedown", onWordOutside);
  };

  // 把词条名铺进浮层（每次开都重铺：词库可能刚拉回来，或者刚在别处加过词）
  function paintWords() {
    const items = node.nai_snippet_items?.() || [];
    wordHint.textContent = items.length
      ? `词库 ${items.length} 条 —— 点一下就插到这张卡（插在光标处）`
      : "词库还没读出来（等一拍再点，或去正面框那儿的「词」里加几条）";
    wordChips.replaceChildren();
    for (const it of items) {
      const chip = document.createElement("span");
      chip.textContent = it.name;
      chip.title = String(it.text ?? "");
      chip.style.cssText =
        "font:11px sans-serif;padding:2px 9px;cursor:pointer;border-radius:10px;" +
        "background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.22);" +
        "color:rgba(255,255,255,.88)";
      chip.addEventListener("pointerdown", (ev) => { ev?.stopPropagation?.(); ev?.preventDefault?.(); });
      chip.addEventListener("click", () => {
        insertSnippet(node, it.text ?? it.name);
        wordHint.textContent = `已插入「${it.name}」—— 继续点，或点别处收起`;
      });
      wordChips.append(chip);
    }
  }

  // 整块重画（只在增删角色/换模型时用；点地图只走 syncMaps，免得打字框被重画打断）
  function render() {
    cardMaps.length = 0;
    if (!list.length) {
      const empty = document.createElement("span");
      empty.textContent = "（还没有角色，点「+ 添加角色」）";
      empty.style.cssText = "font:11px sans-serif;opacity:.55";
      cards.replaceChildren(empty);
      node.nai_chars_empty = empty;
    } else {
      cards.replaceChildren();
      const n = gridSize();
      list.forEach((item, idx) => {
        const card = document.createElement("div");
        card.style.cssText =
          "display:flex;flex-direction:column;gap:5px;padding:6px 7px;border-radius:6px;" +
          "box-sizing:border-box;min-width:0;" +
          "background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.13)";

        const head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:center;gap:6px;font:11px sans-serif";
        const dot = document.createElement("span");
        dot.style.cssText = `width:9px;height:9px;border-radius:50%;flex:none;` +
          `background:${charColor(idx)}`;
        const title = document.createElement("span");
        title.textContent = `角色 ${idx + 1}`;
        title.style.cssText = "opacity:.8";
        // 边号就写在这里：角色 1 和「自动位置」之间的位置显示
        const pos = document.createElement("span");
        pos.style.cssText = "opacity:.85;color:#cfe0ff";
        const btnAuto = document.createElement("span");
        btnAuto.textContent = "自动位置";
        btnAuto.style.cssText =
          "margin-left:auto;cursor:pointer;opacity:.6;text-decoration:underline;flex:none";
        // 「词」：点开一张小挑词浮层，挑中的词插进**这张卡**的提示词框（不用来回跑去正面框那边）
        const btnWord = document.createElement("span");
        btnWord.textContent = "词";
        btnWord.title = "把词库里的词插进这张角色卡（插在你刚才点的位置，连着点好几个都行）";
        btnWord.style.cssText =
          "cursor:pointer;flex:none;padding:0 5px;border-radius:4px;color:rgba(255,255,255,.78);" +
          "background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.22)";
        const btnDel = document.createElement("span");
        btnDel.textContent = "×";
        btnDel.style.cssText = "cursor:pointer;opacity:.7;padding:0 3px;flex:none";
        head.append(dot, title, pos, btnAuto, btnWord, btnDel);

        // 位置地图：是「全域图」——自己占的格写自己的号，别人占的格写别人的号，
        // 两人同一格就两个号并排。点空格 = 自己挪过去，点自己那格 = 恢复自动位置。
        const map = document.createElement("div");
        map.style.cssText = `display:grid;grid-template-columns:15px repeat(${n},${CHAR_CELL}px);` +
          `grid-template-rows:13px repeat(${n},${CHAR_CELL}px);gap:1px;padding:3px;` +
          "border-radius:4px;background:rgba(0,0,0,.25);align-self:flex-start;flex:none";
        const emptyCell = (text) => {
          const el = document.createElement("div");
          el.textContent = text;
          el.style.cssText = "display:flex;align-items:center;justify-content:center;" +
            "font:9px sans-serif;opacity:.4";
          return el;
        };
        map.append(emptyCell(""));
        for (let i = 1; i <= n; i++) map.append(emptyCell(String(i)));
        const cells = [];
        for (let j = 0; j < n; j++) {
          map.append(emptyCell(String(j + 1)));
          for (let i = 0; i < n; i++) {
            const cell = document.createElement("div");
            const mark = (i + 1) % 3 === 0 && i !== n - 1 ? "border-right:1px solid rgba(255,255,255,.30);" : "";
            const markH = (j + 1) % 3 === 0 && j !== n - 1 ? "border-bottom:1px solid rgba(255,255,255,.30);" : "";
            cell.style.cssText = `width:${CHAR_CELL}px;height:${CHAR_CELL}px;box-sizing:border-box;` +
              `cursor:pointer;border-radius:3px;background:rgba(255,255,255,.08);` + mark + markH;
            cell.addEventListener("click", () => {
              const cj = charCellOf(item.y ?? 0.5, n);
              if (charCellOf(item.x ?? -1, n) === i && cj === j) { item.x = null; item.y = null; }
              else { item.x = charCenterOf(i, n); item.y = charCenterOf(j, n); }
              writeBack();
              syncMaps();
            });
            cells.push(cell);
            map.append(cell);
          }
        }
        cardMaps.push({ item, n, cells, pos, map });

        const box = document.createElement("textarea");
        box.value = item.prompt || "";
        box.placeholder = "这个角色的提示词，例如 1girl, silver hair, red dress";
        box.style.cssText =
          "font:11px sans-serif;height:180px;box-sizing:border-box;resize:none;overflow-y:auto;" +
          "padding:4px 6px;border-radius:4px;width:100%;" +
          "background:rgba(0,0,0,.25);border:1px solid rgba(255,255,255,.18);" +
          "color:var(--input-text,#ddd)";
        box.addEventListener("input", () => { item.prompt = box.value; writeBack(); });
        // 让"记住光标"认这个框，并让插词之后把值收回角色数据
        rememberCaret(node, box);
        box.nai_on_insert = (v) => { item.prompt = v; writeBack(); };
        btnWord.addEventListener("pointerdown", (ev) => { ev?.stopPropagation?.(); ev?.preventDefault?.(); });
        btnWord.addEventListener("click", (ev) => {
          ev?.stopPropagation?.();
          if (wordBox === box) closeWords();
          else openWords(box, btnWord);
        });

        btnAuto.addEventListener("click", () => { item.x = null; item.y = null; writeBack(); syncMaps(); });
        btnDel.addEventListener("click", () => {
          list.splice(idx, 1);
          writeBack();
          render();
        });

        card.append(head, map, box);
        cards.append(card);
      });
      node.nai_chars_empty = null;
    }
    syncMaps();
    const lim = limit();
    hint.textContent = list.length
      ? `${list.length}/${lim} 个角色${list.length >= lim ? "（满了）" : ""}`
      : "写 1boy / 1girl 就自动认；人数标签请写在正面提示词里";
  }

  // 就地刷新每张卡的地图与坐标文字：不影响已经打了一半的提示词
  function syncMaps() {
    const cellsOf = list.map((it) =>
      (typeof it.x === "number" && typeof it.y === "number")
        ? [charCellOf(it.x, gridSize()), charCellOf(it.y, gridSize())]
        : null);
    const clash = cellsOf.map((c, a) => !!c && cellsOf.some((o, b) =>
      o && b !== a && o[0] === c[0] && o[1] === c[1]));
    cardMaps.forEach((ref, idx) => {
      const { item, n, cells, pos } = ref;
      if (item !== list[idx]) return;      // 列表变过，等 render() 重画
      const cur = cellsOf[idx];
      cells.forEach((cell, ci) => {
        const i = ci % n, j = Math.floor(ci / n);
        const occ = cellsOf
          .map((c, k) => (c && c[0] === i && c[1] === j ? k : -1))
          .filter((k) => k >= 0);
        cell.textContent = occ.length ? occ.map((k) => k + 1).join(" ") : "";
        cell.style.font = "bold 11px sans-serif";
        cell.style.color = occ.length ? "#0d1420" : "transparent";
        cell.style.background = occ.length ? charRgba(occ[0], .78) : "rgba(255,255,255,.08)";
        cell.style.outline = (cur && cur[0] === i && cur[1] === j) ? "1px solid #eaf2ff" : "none";
        cell.style.borderColor = occ.length > 1 ? "#ffd479" : "rgba(255,255,255,.30)";
        cell.style.borderRadius = "3px";
        cell.title = `第 ${i + 1} 列，第 ${j + 1} 行`;
      });
      if (cur) {
        pos.textContent = `位置 (${cur[0] + 1},${cur[1] + 1})`;
        pos.style.color = clash[idx] ? "#ffc46b" : "#cfe0ff";
        pos.title = clash[idx] ? "和别的角色在同一格" : "这个角色的中心点在第几列、第几行";
      } else {
        pos.textContent = "自动位置";
        pos.style.color = "#cfe0ff";
        pos.title = "没指定位置，由 NAI 自己排";
      }
    });
  }

  btnAdd.addEventListener("click", () => {
    if (list.length >= limit()) {
      hint.textContent = `最多 ${limit()} 个角色`;
      return;
    }
    list.push({ prompt: "", x: null, y: null });
    writeBack();
    render();
  });

  const place = () => {
    const rect = anchor?.getBoundingClientRect?.();
    if (!rect) return;
    const viewport = Number(window.innerWidth) || 1920;
    const screenH = Number(window.innerHeight) || 1080;
    const width = Math.round(Number(wrap.getBoundingClientRect?.().width) || size.w);
    const height = Math.round(Number(wrap.getBoundingClientRect?.().height) || size.h);
    let left = Number(rect.left) || 0;
    if (left + width > viewport - 10) left = Math.max(10, viewport - 10 - width);
    wrap.style.left = `${Math.round(left)}px`;
    // 面板比之前大得多：下面放不下就往上收，别让「+ 添加角色」跑到屏幕外
    const below = (Number(rect.bottom) || 0) + 6;
    const top = (below + height > screenH - 10)
      ? Math.max(10, Math.min(below, screenH - 10 - height))
      : below;
    wrap.style.top = `${Math.round(top)}px`;
  };
  const onDocDown = (ev) => {
    const t = ev?.target;
    const inside = (el) => el && (el === t || (typeof el.contains === "function" && el.contains(t)));
    if (inside(wrap) || inside(anchor)) return;
    setOpen(false);
  };
  const onKeyDown = (ev) => {
    if (ev?.key === "Escape") { closeWords(); setOpen(false); }
  };
  const onResize = () => { if (openState.open) place(); };
  // 面板右下角拖大之后：别超出窗口，松手才记进工作流（拖动过程不写，免得刷爆）
  let sizeTimer = 0;
  const onWrapResize = () => {
    const vw = Number(window.innerWidth) || 1920;
    const vh = Number(window.innerHeight) || 1080;
    const bw = readPx(wrap, "width");
    const bh = readPx(wrap, "height");
    if (bw > vw - 20) wrap.style.width = `${vw - 20}px`;
    if (bh > vh - 20) wrap.style.height = `${vh - 20}px`;
    if (sizeTimer) clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => { sizeTimer = 0; saveSize(); }, 300);
  };

  function setOpen(open) {
    openState.open = open;
    if (open) {
      if (node.nai_snippets_close) node.nai_snippets_close();   // 两个浮层只开一个
      place();
      wrap.style.display = "flex";      document.addEventListener?.("mousedown", onDocDown);
      document.addEventListener?.("keydown", onKeyDown);
      window.addEventListener?.("resize", onResize);
    } else {
      wrap.style.display = "none";
      closeWords();                                          // 面板收起，挑词浮层也跟着收
      document.removeEventListener?.("mousedown", onDocDown);
      document.removeEventListener?.("keydown", onKeyDown);
      window.removeEventListener?.("resize", onResize);
    }
    node.nai_refresh_tabs?.();
  }
  node.nai_chars_close = () => setOpen(false);
  node.nai_paint_chars_tab = () => {
    const on = ";background:rgba(255,255,255,.13);color:rgba(255,255,255,.88)";
    const off = ";color:rgba(255,255,255,.78)";
    tab.style.cssText = "padding:1px 9px;cursor:pointer;border-radius:4px"
      + (openState.open ? on : off);
  };
  tab.addEventListener("click", () => setOpen(!openState.open));

  try { (document.body ?? document.documentElement)?.appendChild?.(wrap); } catch (e) { /* 忽略 */ }
  try { (document.body ?? document.documentElement)?.appendChild?.(wordPanel); } catch (e) { /* 忽略 */ }
  wrap.addEventListener?.("mouseup", onWrapResize);      // 拖完角记尺寸
  node.nai_chars_popover = wrap;
  node.nai_chars_word_panel = wordPanel;                 // 方便测试/调试拿到这张挑词浮层
  node.nai_chars_word_open = (box, btn) => openWords(box, btn);
  node.nai_chars_word_close = () => closeWords();
  // 词库是异步拉回来的：它一到就把浮层里的词条补上（不用用户"再点一次"）
  node.nai_paint_words = () => { if (wordBox) paintWords(); };
  node.nai_chars_render = render;
  node.nai_chars_sync = syncMaps;                        // 点地图只同步，不重画打字框
  node.nai_parse_characters = parseCharValue;            // 老格式迁移用（也方便测试）
  render();
  node.nai_paint_chars_tab();
}

function setupNode(node) {
  if (node.naiq_done) return;
  node.naiq_done = true;

  for (const w of node.widgets || []) {
    if (LABELS[w.name]) w.label = LABELS[w.name];
    // 参考图是「可上传的下拉框」，前端会自己再挂一个名叫 upload 的控件，
    // 它的值（"image"）也会被写进 widgets_values —— 结果就是末尾多一个值，
    // 载入时这个多出来的值会顶到后面新加的控件上（报 Value not in list）。
    if (w.name === "upload") w.serialize = false;
    // 「角色提示词」先不在界面上露出：它要等角色卡（点击添加角色）那版做完再一起出现。
    // 这里只是隐藏，值还在、工作流里照样保存，随时可以放出来。
    if (w.name === "characters") w.hidden = true;
    w.naiq_default = w.value;
  }

  const panel = makePanel();
  node.nai_panel = panel;     // 别的函数（比如提示词框的诊断）也要能用到这块面板
  let ok = false;
  try {
    if (typeof node.addDOMWidget === "function") {
      const w = node.addDOMWidget("naiq_panel", "naiq_panel", panel.wrap, {
        getValue: () => "", setValue: () => {},
      });
      // 面板只是显示，不该被写进工作流文件（否则 widgets_values 会多一个空值）
      if (w) w.serialize = false;
      // 高度也钉个范围：不然节点多出来的空白会被布局全塞给这个面板，变成一个大空框
      panel.options = w?.options ?? {};
      panel.options.getMinHeight = () => slotOf(140);
      panel.options.getMaxHeight = () => slotOf(220);
      ok = true;
    } else {
      // 兜底：前端不支持 DOM 控件时，用普通文本框显示（样式朴素，但数字照样能看见）
      panel.fallback = node.addWidget("text", "预计消耗（Anlas）", "", () => {});
      panel.fallback.serialize = false;
    }
  } catch (e) {
    console.error("[NAI 快捷出图] 面板创建失败，改用普通文本框：", e);
    try {
      panel.fallback = node.addWidget("text", "预计消耗（Anlas）", "", () => {});
      panel.fallback.serialize = false;
    } catch (e2) {
      console.error("[NAI 快捷出图] 兜底文本框也失败：", e2);
    }
  }

  node.nai_opus = undefined;
  node.nai_ref_size = null;
  const dirButtons = makeDirectionButtons(node);
  refreshEstimate(node, panel);
  loadRefSize(node, panel);

  panel.btn.addEventListener("click", () => checkToken(node, panel));
  // 「关于」：点 i 打开居中说明页（说明正文在文件顶部的 ABOUT_SECTIONS）
  setupAbout(panel);
  panel.about.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    if (panel.el?.style?.display === "flex") closeAbout(panel);
    else openAbout(panel);
  });
  node.nai_about_open = () => openAbout(panel);
  node.nai_about_close = () => closeAbout(panel);

  for (const name of RESIZABLE_BOXES) makeBoxResizable(node, name);

  // 快捷词库 + 角色卡（都是浮层，入口是正面框右上角那个「词 角」小胶囊）
  setupSnippets(node);
  setupCharacters(node);

  // 参考图那一行：两半按钮（图1 / 图2），接管两个隐藏的下拉
  setupReferenceRow(node);

  // 控件之间不再额外插空白：每个控件自带 15px 上下留白，已经够了
  // （以前在正面框/按钮行上下插过 16px、30px 的空白，叠起来太占地方）

  // 面板在节点底部，节点太矮会看不到 —— 按控件实际需要的高度兜底
  try {
    const need = Math.max(NODE_MIN_H, node.computeSize?.()[1] ?? 0);
    if ((node.size?.[1] ?? 0) < need) node.setSize([Math.max(node.size?.[0] ?? 580, 580), need]);
  } catch (e) { /* 忽略 */ }

  // 分组标题条（可点，收起/展开）+ 按内容把节点高度调好
  setupFoldGroups(node);
  try {
    node.arrange();
    node.setDirtyCanvas(true, true);
  } catch (e) { /* 忽略 */ }

  console.log(`[NAI 快捷出图] 面板已挂载（DOM 控件：${ok}）`, panel.est.textContent);

  const watch = ["size_tier", "size_direction", "follow_reference", "steps",
                 "reference", "reference2", "ref_strength", "model", "characters"];
  const orig = node.onWidgetChanged?.bind(node);
  node.onWidgetChanged = function (name, ...rest) {
    const r = orig ? orig(name, ...rest) : undefined;
    if (name === "reference" || name === "reference2") {
      loadRefSize(this, panel);
    } else if (watch.includes(name)) {
      // 重新勾上「尺寸跟随参考图比例」时，按钮高亮要切回参考图朝向
      if (name === "follow_reference") this.nai_dir_paint?.();
      refreshEstimate(this, panel);
    }
    return r;
  };

  // 载入工作流时若已填令牌，自动测一次
  if ((wv(node, "token")?.value || "").trim()) {
    setTimeout(() => checkToken(node, panel), 600);
  }

  // 前端存控件值时用的是「控件下标」当键（e.widgets_values[n] = 值），
  // 被跳过的控件（serialize:false，就是我那几个 DOM 控件）会在数组里留 null 空洞，
  // 而还原来时是按顺序挤着填的 —— 空洞会把后面的值整体顶错位，参数就串了
  // （现象：model 拿到令牌、steps 拿到模型名，后端报一串 Value not in list）。
  // 存之前把空洞挤掉，文件里就是紧凑的一串。
  const origSerialize = node.serialize;
  node.serialize = function (...args) {
    const data = origSerialize ? origSerialize.apply(this, args) : undefined;
    if (Array.isArray(data?.widgets_values)) {
      data.widgets_values = data.widgets_values.filter((v) => v !== null && v !== undefined);
    }
    return data;
  };

  // 老文件里已经带空洞的（之前版本存的），载入后按控件名纠正一遍，别再让它继续串位。
  const origConfigure = node.onConfigure;
  node.onConfigure = function (info) {
    const r = origConfigure ? origConfigure.apply(this, arguments) : undefined;
    const named = info?.widgets_values_named;
    if (named) {
      for (const w of this.widgets ?? []) {
        if (w.serialize !== false && w.name in named) w.value = named[w.name];
      }
    }
    // 载入后值可能和刚创建时的默认值不一样（比如存的是横图、默认是竖图）。
    // 不重画的话按钮高亮会停在默认值上 —— 看起来"选了竖图"，实际值是横图。
    clampComboValues(this);
    dirButtons?.paint();
    refreshEstimate(this, panel);
    return r;
  };

  // 出图完成后把这次的真实种子显示出来（后端通过 ui.nai_seed 回传）。
  // 种子框填 0 时真实值是随机的，不显示出来就没法复现同一张图。
  const api = window.comfyAPI?.api?.api;
  if (api?.addEventListener) {
    api.addEventListener("executed", (e) => {
      const d = e?.detail;
      if (!d || String(d.node) !== String(node.id)) return;
      const seed = d.output?.nai_seed?.[0];
      if (seed !== undefined) {
        panel.seedLine.textContent = `本次种子：${seed}（想复现就填进「种子」框）`;
      }
      // 出图会消耗额度（点数 / 剩余百分比都变），等几秒让服务端记完账再刷新一次
      setTimeout(() => {
        if ((wv(node, "token")?.value || "").trim()) fetchAccount(node, panel, true).catch(() => {});
      }, 2500);
    });
  }
}

// 存图节点的旧值升级：以前文件名固定是 nai，现在默认用正面提示词。
// 只在"还停在旧默认值"时改，用户自己填过的名字一律不动。
const LEGACY_PREFIXES = ["nai", "NAI/nai", "NAI\\nai"];
const NEW_PREFIX = "NAI/{positive}";

function hookSaveNode(nodeType) {
  const onConfigure = nodeType.prototype.onConfigure;
  nodeType.prototype.onConfigure = function (info) {
    const r = onConfigure ? onConfigure.apply(this, arguments) : undefined;
    const w = (this.widgets ?? []).find((x) => x.name === "filename_prefix");
    if (w && LEGACY_PREFIXES.includes(String(w.value))) w.value = NEW_PREFIX;
    return r;
  };
}

// ---- 精简「运行」按钮那一组：只留那颗大运行键（可配置，见 QUEUE_TRIM）----
// 运行键那一组原本有：① 批次数量（数字框 + 上下两个小箭头）② 运行键
//                      ③ 下拉箭头（运行 / 变更时 / 立即）④ 齿轮（队列设置）
// 这里只隐藏 ①③④，运行键和它外面的拖动处（悬浮 actionbar）都留着。
// 定位用的是 ComfyUI 自己的 data-testid 与 class（实测自前端包 ComfyQueueButton-*.js）：
//   · 整组        .queue-button-group
//   · 运行键      [data-testid="queue-button"]      ← 留
//   · 批次数量    .batch-count                      ← 隐藏
//   · 齿轮        [data-testid*="settings"]         ← 隐藏
//   · 下拉箭头    没有 testid，按"组内非运行键的 button"兜底隐藏
// 前端升级后类名若变了，最坏情况只是"不隐藏了"，不影响任何功能。
const QUEUE_TRIM = {
  on: true,          // 不想隐藏就改成 false
  batch: true,       // ① 批次数量
  arrow: true,       // ③ 下拉箭头
  gear: true,        // ④ 齿轮
};

function injectQueueTrim() {
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc || doc.getElementById("naiq-queue-trim")) return;
  const rules = [];
  if (QUEUE_TRIM.batch) rules.push(".queue-button-group .batch-count, .batch-count");
  if (QUEUE_TRIM.gear) {
    rules.push('.queue-button-group [data-testid*="settings" i]',
      '.queue-button-group [aria-label*="settings" i]');
  }
  if (QUEUE_TRIM.arrow) {
    // 组里除了运行键以外的 button，就是下拉箭头 / 齿轮（齿轮再加一条 testid 兜底）
    rules.push(".queue-button-group button:not([data-testid='queue-button'])");
  }
  if (!rules.length) return;
  const css = `${rules.join(",\n")} { display: none !important; }\n`
    // 只剩一颗运行键了：圆角两侧都补上，别留下"半边直角"的接缝
    + ".queue-button-group [data-testid='queue-button'] { border-radius: 8px !important; }\n";
  const style = doc.createElement("style");
  style.id = "naiq-queue-trim";
  style.textContent = css;
  (doc.head ?? doc.documentElement)?.appendChild?.(style);
}

// 排障：把这颗运行键那一组的真实 DOM 结构写进 ComfyUI 日志（按不到 F12 就只能走日志）
function dumpQueueDom() {
  if (!USAGE_DEBUG) return;
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc) return;
  const group = doc.querySelector(".queue-button-group");
  if (!group) {
    _log("[NAI 快捷出图] 没找到 .queue-button-group（运行键那组）");
    return;
  }
  const describe = (el, depth) => {
    if (depth > 2) return [];
    return [...(el.children ?? [])].map((c) => {
      const cls = typeof c.className === "string" ? c.className : "";
      const head = `${"  ".repeat(depth)}<${c.tagName}`
        + ` class="${cls.slice(0, 70)}"`
        + `${c.dataset?.testid ? ` testid=${c.dataset.testid}` : ""}`
        + `${c.getAttribute?.("aria-label") ? ` aria=${c.getAttribute("aria-label")}` : ""}>`;
      return [head, ...describe(c, depth + 1)].join(" | ");
    });
  };
  const dom = [group, ...describe(group, 0)].join("\n   ");
  const shown = group.getBoundingClientRect?.();
  _log(`[NAI 快捷出图] 运行键那组的 DOM：宽×高=${Math.round(shown?.width || 0)}×${Math.round(shown?.height || 0)}`
    + `｜隐藏开关=${JSON.stringify(QUEUE_TRIM)}\n   ${dom}`);
}

app?.registerExtension?.({
  name: "NAI.Quick.Estimate",
  async setup() {
    // 精简运行键那一组（样式注入，越早越好）
    injectQueueTrim();
    // 前端可能稍后才把按钮挂上，晚一点再 dump 一次真实结构
    setTimeout(() => { try { injectQueueTrim(); dumpQueueDom(); } catch (e) { /* 忽略 */ } }, 2500);
  },
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name === SAVE_NODE_NAME) {
      hookSaveNode(nodeType);
      return;
    }
    if (nodeData?.name !== NODE_NAME) return;
    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const r = onNodeCreated ? onNodeCreated.apply(this, arguments) : undefined;
      setupNode(this);
      return r;
    };
  },
});
