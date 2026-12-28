"""NAI 快捷出图：只留必要字段的 NovelAI 出图节点。

画布上只有：token / 代理 / 模型 / 正负提示词 / 尺寸 / 步数 / 参考图 / 参考强度 / 种子。

底层不重复实现网络请求——按路径加载并复用同层 ComfyUI-NovelAI-Cloud 的：
  models_catalog.py  模型表、尺寸表、UC 预设
  nai_api.py         载荷构造 build_payload / 客户端 NovelAIClient（含 429 重试与解包）
  anlas.py           Anlas 消耗预估
这三个文件只用标准库，可以安全独立加载。

CFG 不暴露：按模型自动跟随官方默认（V5 → 6.0，V4.5 → 5.0）。
"""

import hashlib
import importlib.util
import io
import json
import os
import random
import sys
import time

import numpy as np
import torch
from PIL import Image

_CUSTOM_NODES = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_NAI_DIR = os.path.join(_CUSTOM_NODES, "ComfyUI-NovelAI-Cloud")
_LOAD_ERROR = None


def _load(mod_name, filename, folder=None):
    path = os.path.join(folder or _NAI_DIR, filename)
    if not os.path.isfile(path):
        raise FileNotFoundError(f"找不到官方节点文件：{path}")
    spec = importlib.util.spec_from_file_location(mod_name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    spec.loader.exec_module(module)
    return module


try:
    models_catalog = _load("nai_models_catalog", "models_catalog.py")
    nai_api = _load("nai_api_core", "nai_api.py")
    anlas = _load("nai_anlas", "anlas.py")
    # 快捷词库（本目录），提示词里的别名要在这里展开
    snippets = _load("nai_snippets_store", "snippets.py", os.path.dirname(os.path.abspath(__file__)))
except Exception as exc:
    models_catalog = nai_api = anlas = snippets = None
    _LOAD_ERROR = f"{type(exc).__name__}: {exc}"


def _say(*args, **kw):
    """打日志的兜底版本：控制台编码（GBK）编不出的字符替换成 ? 再打，绝不抛异常。

    为什么需要：print 遇到编不出的字符会抛 UnicodeEncodeError，
    而 ComfyUI 打印这个异常时又编不出来 —— 结果是执行线程直接死掉、
    任务永远卡在 0%（2026-09-25 那次日志里的 1024^2 就是这么挂的）。
    宁可日志里出现几个问号，也不能让出图挂掉。
    """
    try:
        print(*args, **kw)
    except UnicodeEncodeError:
        safe = [str(a).encode("gbk", "replace").decode("gbk", "replace") for a in args]
        print(*safe, **kw)
# 只暴露这两个模型
MODEL_CHOICES = ["V4.5 完整版", "V5 完整版"]

NO_REFERENCE = "(不使用，随机画)"

# 尺寸拆成两维：档位（下拉）× 方向（前端三个按钮）→ 官方预设分辨率
# 壁纸档只有竖/横（官方不支持方图），选方图时 run() 会退回横图
TIER_MAP = {"常规图": "常规", "大图": "大图", "壁纸": "壁纸"}
DIR_MAP = {"竖图": "竖", "横图": "横", "方图": "方"}

# 精确参考（Precise Reference）的参考类型 → 官方 API 的 base_caption 取值
REF_TYPES = {"角色": "character", "风格": "style", "角色+风格": "character&style",
             "服装": "costume"}

# 分角色提示词（Character Prompts）：V4.5 官方最多 6 个，V5 官方文档写的是 22 个
CHAR_LIMIT = {"V4.5 完整版": 6, "V5 完整版": 22}


def pick_estimate(est_plain, est_opus, sub):
    """按账户档位挑「真正适用」的那份估价，返回 (估价, 一句说明)。

    Opus 订阅在 面积 ≤1024x1024 且 步数 ≤28 时是免费的（est_opus["total"] == 0）。
    以前这里不管档位，一律拿「非 Opus」的价去比余额 ——
    于是 Opus 用户想出一张 0 Anlas 的图，会被自己的余额拦下来
    （2026-09-25 实测：Opus、余额 11、832×1216@28 步，本应付 0，却报"预计需要 20"）。
    """
    sub = sub or {}
    if sub.get("anlas_unlimited"):
        return est_opus, "无限额度"
    if sub.get("opus"):
        return est_opus, f"Opus 订阅（{sub.get('tier_name') or 'opus'}）"
    name = sub.get("tier_name") or "未知档位"
    if not sub.get("tier"):
        return est_plain, "档位没读到（按非 Opus 保守估）"
    if not sub.get("active"):
        return est_plain, f"{name} 订阅（已过期）"
    return est_plain, f"{name} 订阅"


def parse_characters(text):
    """把角色卡里存的东西解析成角色提示词列表。

    现在前端存的是 JSON（角色卡面板写进去的）：
        [{"prompt": "1girl, silver hair", "x": 0.1, "y": 0.5}, ...]
    x/y 为 null 表示不指定位置（交给 NovelAI 按顺序安排）。

    也兼容老格式（一行一个角色，之前用文本框时留下的）：
        提示词 | x,y | 负面词
    两种都认不出来就返回空列表，不影响出图。
    """
    raw_text = (text or "").strip()
    if not raw_text:
        return []

    # 1) JSON（角色卡面板的新格式）
    if raw_text.startswith("["):
        try:
            data = json.loads(raw_text)
        except ValueError:
            # 看着像 JSON 但坏了：宁可当空，也不要把这段乱码当提示词发出去
            _say("[NAI 快捷出图] 角色提示词是坏的 JSON，本次按「没有角色」处理", flush=True)
            return []
        if isinstance(data, list):
            out = []
            for it in data:
                if isinstance(it, str):
                    it = {"prompt": it}
                if not isinstance(it, dict):
                    continue
                prompt = str(it.get("prompt", "")).strip()
                if not prompt:
                    continue
                item = {"prompt": prompt, "x": None, "y": None, "negative": ""}
                for key in ("x", "y"):
                    val = it.get(key)
                    if isinstance(val, (int, float)) and not isinstance(val, bool):
                        item[key] = min(1.0, max(0.0, float(val)))
                if item["x"] is None:
                    item["y"] = None          # 没给 x 就整条当"不指定位置"
                if isinstance(it.get("negative"), str):
                    item["negative"] = it["negative"]
                out.append(item)
            return out

    # 2) 老格式：一行一个角色
    out = []
    for raw in raw_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = [p.strip() for p in line.replace("｜", "|").split("|")]
        if not parts[0]:
            continue
        item = {"prompt": parts[0], "x": None, "y": None, "negative": ""}
        if len(parts) > 1 and parts[1]:
            xy = parts[1].replace("，", ",").split(",")
            try:
                item["x"] = min(1.0, max(0.0, float(xy[0])))
                item["y"] = min(1.0, max(0.0, float(xy[1]))) if len(xy) > 1 else 0.5
            except ValueError:
                pass      # 坐标写错了就当没写，不因此掐断出图
        if len(parts) > 2:
            item["negative"] = parts[2]
        out.append(item)
    return out


def _input_images():
    """input 目录里可选的图片（给下拉框用）。"""
    try:
        import folder_paths
        d = folder_paths.get_input_directory()
        files = [f for f in os.listdir(d) if os.path.isfile(os.path.join(d, f))]
        try:
            files = folder_paths.filter_files_content_types(files, ["image"])
        except Exception:
            exts = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif")
            files = [f for f in files if os.path.splitext(f)[1].lower() in exts]
        return [NO_REFERENCE] + sorted(files)
    except Exception:
        return [NO_REFERENCE]


def _load_reference(name):
    import folder_paths
    return Image.open(folder_paths.get_annotated_filepath(name)).convert("RGB")


def _snap64(v, lo=64, hi=4096):
    """NAI 要求宽高是 64 的倍数；顺便夹到服务端肯接受的范围里。"""
    v = int(round(int(v) / 64.0)) * 64
    return max(lo, min(hi, v))


def _closest_preset(width, height, tier):
    """按参考图比例挑最接近的官方尺寸档。

    只在所选档位里挑：否则选了「常规图」却因为比例接近而跳到「壁纸档」，
    Anlas 花费会突然翻好几倍。
    """
    target = width / max(1, height)
    best = None
    for (t, aspect), (pw, ph) in models_catalog.SIZE_PRESETS.items():
        if t != tier:
            continue
        err = abs((pw / ph) - target)
        if best is None or err < best[0]:
            best = (err, (pw, ph))
    return best[1] if best else models_catalog.resolve_size(tier, "竖")


class NAIQuick:
    @classmethod
    def INPUT_TYPES(cls):
        # display_name 是前端标签的来源，放在这里就不依赖浏览器那边的 JS 了。
        # 顺序 = 画布上的显示顺序：前面「画面」组（提示词+参考图+尺寸），后面「设置」组。
        # ⚠️ 改顺序会让老工作流的位置值错位（前端是按控件下标存的），
        #    靠 JS 里 onConfigure 按名字纠正（widgets_values_named）；新控件一律加在末尾。
        return {
            "required": {
                "positive": ("STRING", {"default": "", "multiline": True,
                                        "display_name": "正面提示词",
                                        "tooltip": "正面提示词"}),
                "negative": ("STRING", {"default": "", "multiline": True,
                                        "display_name": "负面提示词",
                                        "tooltip": "负面提示词（可留空）"}),
                "reference": (_input_images(), {"image_upload": True,
                                                "display_name": "参考图1（角色/风格）",
                                                "tooltip": "上传图 → 精确参考：照着图里的人物/画风重新画一张；"
                                                           "选回第一项 = 不使用。"
                                                           "类型由下面的「参考类型」决定（角色 / 风格 / 角色+风格）"}),
                "size_tier": (list(TIER_MAP.keys()), {"default": "常规图",
                                                      "display_name": "尺寸档位",
                                                      "tooltip": "常规图最省 Anlas；大图更清晰也更贵；"
                                                                 "壁纸 = 1088×1920 / 1920×1088（约 1080p，官方没有方图）"}),
                "size_direction": (list(DIR_MAP.keys()), {"default": "竖图",
                                                          "display_name": "画面方向",
                                                          "tooltip": "横图/竖图/方图：前端是三个按钮，点一下就能改"}),
                "token": ("STRING", {"default": "", "multiline": False, "password": True,
                                     "display_name": "NovelAI 令牌（pst- 开头）",
                                     "tooltip": "NovelAI Persistent API Token（pst- 开头）"}),
                "proxy": ("STRING", {"default": "", "multiline": False,
                                     "display_name": "代理地址",
                                     "tooltip": "HTTP 代理；用系统代理或 TUN 模式可留空"}),
                "model": (MODEL_CHOICES, {"default": "V4.5 完整版",
                                          "display_name": "模型"}),
                "follow_reference": ("BOOLEAN", {"default": True,
                                                 "display_name": "尺寸跟随参考图比例",
                                                 "tooltip": "开：在同档位里按参考图比例挑尺寸（防拉伸）"}),
                "steps": ("INT", {"default": 28, "min": 1, "max": 50, "step": 1,
                                  "display_name": "步数",
                                  "tooltip": "Opus 订阅 + ≤1024x1024 + ≤28 步 → 首张免费"}),
                "ref_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05,
                                           "display_name": "参考强度（1 = 满）",
                                           "tooltip": "参考图对结果的影响强度，1 最强；只有上传了参考图才生效"}),
                # control_after_generate 关掉：否则前端会给 seed 自动挂一个“生成后控制”下拉框，
                # 每次出图自动改种子，反而看不出规律。这里改成 0 = 每次随机。
                "seed": ("INT", {"default": 0, "min": 0, "max": 4294967295,
                                 "control_after_generate": False,
                                 "display_name": "种子（0 = 每次随机）",
                                 "tooltip": "0 = 每次随机（推荐）；填固定数字则复现同一张图"}),
                # 下面两个跟参考图有关，但刻意放在最后：
                # 前端是按控件顺序还原工作流里的值的，插在中间会让已有的值整体错位。
                "ref_type": (list(REF_TYPES.keys()), {"default": "角色",
                                                      "display_name": "参考类型",
                                                      "tooltip": "角色：照着图里的人物画；风格：照画风；"
                                                                 "角色+风格：两者都参考。只有上传了参考图才生效"}),
                "ref_fidelity": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05,
                                           "display_name": "保真度（1 = 尽量还原）",
                                           "tooltip": "参考图的还原程度（官方的 Fidelity），"
                                                      "1 = 尽量还原；只有上传了参考图才生效"}),
                # 分角色提示词（现在由「角」面板写入 JSON）。老规矩：新控件一律加在最后
                "characters": ("STRING", {"default": "", "multiline": True,
                                          "display_name": "角色提示词（分角色）",
                                          "tooltip": "由「角」面板管理，不用手改"}),
                # 第二张参考图。同样加在最后（前端按控件顺序还原值，插中间会让老工作流错位）；
                # 界面上由前端把它摆到参考图1 旁边，两半并成一行。
                "reference2": (_input_images(), {"image_upload": True,
                                                 "display_name": "参考图2（服装，仅 V5）",
                                                 "tooltip": "第二张精确参考图 = 服装参考（V5 专属）："
                                                            "照着这张图里的衣服画，提示词里就不用堆服装 tag 了。"
                                                            "和参考图1 一起用时：图1 锁人物、图2 锁衣服。"
                                                            "每张额外 +5 Anlas"}),
                # 自定义尺寸。同样加在最后（老工作流的位置值才不会错位）；
                # 界面上由前端摆到「尺寸档位」下面，两个数字并排一行。
                # 0 = 跟随「尺寸档位 × 画面方向」的官方预设。
                "size_width": ("INT", {"default": 0, "min": 0, "max": 4096, "step": 64,
                                       "display_name": "自定义宽（0 = 跟随档位）",
                                       "tooltip": "64 的倍数，填别的会自动吸附；0 = 用档位×方向的预设"}),
                "size_height": ("INT", {"default": 0, "min": 0, "max": 4096, "step": 64,
                                        "display_name": "自定义高（0 = 跟随档位）",
                                        "tooltip": "64 的倍数，填别的会自动吸附；0 = 用档位×方向的预设"}),
                # 中转站支持。同样加在最末，老工作流不受影响。
                # 留空 = 官方 NovelAI（token 填 pst-）；填了 = 走中转（token 填 sk-）。
                "api_base": ("STRING", {"default": "", "multiline": False,
                                        "display_name": "接口地址",
                                        "tooltip": "留空走官方 NovelAI；填中转站根地址"
                                                   "（如 https://你的中转站地址）即可用中转 Key"}),
                # 用了参考图就把文件名（去扩展名）加到提示词最前面。同样加在最末。
                "auto_ref_name": ("BOOLEAN", {"default": True,
                                              "display_name": "参考图名字加到提示词",
                                              "tooltip": "开了之后，选参考图会自动在提示词最前面加"
                                                         "「,文件名,」；换图自动换、切回不使用自动删"}),
            }
        }

    RETURN_TYPES = ("IMAGE", "NAI_PNG")
    RETURN_NAMES = ("图像", "NAI 原始图（带官方元数据）")
    FUNCTION = "run"
    CATEGORY = "NovelAI"
    DESCRIPTION = ("NovelAI 云端出图（精简版）：档位(常规/大图/壁纸) × 方向(横/竖/方) 选尺寸，"
                   "也能在设置里手填宽高（64 的倍数，自动吸附）；"
                   "参考图用 Precise Reference（精确参考：照人物/画风重新画），"
                   "V4.5 和 V5 都支持精确参考，选哪个模型就用哪个模型跑。"
                   "「角色提示词」可一行一个角色分开写，还能各自指定位置。"
                   "节点底部实时显示本次预计消耗的 Anlas；"
                   "Opus 订阅 + 尺寸 ≤1024x1024 + 步数 ≤28 时首张免费。")

    @classmethod
    def IS_CHANGED(cls, seed=0, reference=NO_REFERENCE, **_):
        """判断是否要重新执行。

        - seed = 0（随机模式）→ 每次 Run 都重新生成（否则会吃缓存，你以为在出新图其实没调 API）
        - seed 固定 → 只在换了参考图时重跑，其余情况复用缓存（同参数不重复扣费）
        """
        if not seed:
            return float(time.time())
        if reference == NO_REFERENCE:
            return 0.0
        try:
            import folder_paths
            path = folder_paths.get_annotated_filepath(reference)
            return hashlib.sha256(f"{path}:{os.path.getmtime(path)}".encode()).hexdigest()
        except Exception:
            return float(time.time())

    def run(self, token, proxy, model, positive, negative, size_tier, size_direction,
            follow_reference, steps, reference, ref_strength, seed, ref_type, ref_fidelity,
            characters="", reference2=NO_REFERENCE, size_width=0, size_height=0,
            api_base="", auto_ref_name=True):
        if _LOAD_ERROR:
            raise RuntimeError(
                f"无法加载官方节点代码，请确认 custom_nodes\\ComfyUI-NovelAI-Cloud 还在：{_LOAD_ERROR}")
        if not token.strip():
            raise ValueError("请先填入 NovelAI API Token（pst- 开头）")
        if not positive.strip():
            raise ValueError("正面提示词是空的")

        # ---- 尺寸：自定义优先；没填（0）或正好等于预设就走「档位 × 方向」 ----
        # 勾了"跟随参考图"时，下面会按第一张参考图的比例覆盖（只覆盖预设那条路）
        tier = TIER_MAP[size_tier]
        预设 = models_catalog.resolve_size(tier, DIR_MAP[size_direction])
        if not 预设:
            # 壁纸档官方没有方图 —— 退回横图（壁纸基本是宽屏），并说一句
            预设 = models_catalog.resolve_size(tier, "横") or models_catalog.resolve_size(tier, "竖")
            _say(f"[NAI 快捷出图] 「{size_tier}」没有「{size_direction}」，改用 {预设[0]}x{预设[1]}")
        width, height = 预设
        填的 = (_snap64(size_width) if int(size_width or 0) > 0 else 0,
                _snap64(size_height) if int(size_height or 0) > 0 else 0)
        # 只有"填了、而且和档位预设不一样"才算自定义 —— 等于预设时行为跟以前完全一致
        自定义 = 填的 != (0, 0) and 填的 != 预设
        if 自定义:
            width, height = 填的
            _say(f"[NAI 快捷出图] 用自定义尺寸 {width}x{height}（档位预设是 {预设[0]}x{预设[1]}）")

        # ---- 参考图：最多两张，各自有分工 ----
        #   图1 → 跟着「参考类型」下拉走（角色 / 风格 / 角色+风格）
        #   图2 → 固定当服装参考（V5 的 Outfit Reference，API 类型值 costume）
        # 只填一半就用那一张；两个都填 = 图1 锁人、图2 锁衣服。
        ref_type_api = REF_TYPES.get(ref_type, "character")
        来源 = [(reference, ref_type_api), (reference2, "costume")]
        ref_names = [n for n, _t in 来源 if n and n != NO_REFERENCE]
        # 同一张图选在两边时只发一次，避免白扣一份 +5（类型以先出现的为准）
        deduped = []
        类型表 = {}
        for n, t in 来源:
            if n and n != NO_REFERENCE and n not in deduped:
                deduped.append(n)
                类型表[n] = t
        ref_pils = [_load_reference(n) for n in deduped]
        refs = [{
            "b64": nai_api.image_to_b64_png(pil),
            "bytes": nai_api.prepare_director_reference(pil),
            "type": 类型表[n],
            "strength": float(ref_strength),
            "fidelity": float(ref_fidelity),
        } for n, pil in zip(deduped, ref_pils)]

        # ---- 有参考图且开启跟随时，按第一张参考图的比例挑（自定义尺寸优先，不被覆盖）----
        if ref_pils and follow_reference and not 自定义:
            first = ref_pils[0]
            followed = _closest_preset(first.width, first.height, tier)
            if followed != (width, height):
                _say(f"[NAI 快捷出图] 尺寸跟随参考图比例：{first.width}x{first.height} "
                      f"→ {followed[0]}x{followed[1]}（覆盖了你点选的「{size_direction}」；"
                      f"想按方向走就点一下方向按钮，它会自动关掉「尺寸跟随参考图比例」）")
            width, height = followed

        # ---- 模型与 CFG（CFG 自动跟随模型官方默认）----
        model_id = models_catalog.resolve_model_id(model, "")
        family = models_catalog.get_family(model_id)

        # 精确参考的模型支持：2026-11-25 实测 V5 已支持（同样的 director_reference_* 字段
        # 能正常出图，且官方元数据里完整记录了参考类型/强度/保真度）。
        # 所以这里不再自动降级 —— 你用哪个模型就跑哪个。
        # 服装参考（Outfit Reference）官方只支持 V5。
        # 注意不能用 family 判断 —— models_catalog 里 V4/V4.5/V5 的 family 全是 'v4plus'，
        # 只有 V3 是 'v3'，拿 family 比等于恒真。直接看模型 id。
        if refs and any(r["type"] == "costume" for r in refs) \
                and not model_id.startswith("nai-diffusion-5"):
            raise RuntimeError(
                f"服装参考只在 V5 可用（官方限制，当前是 {model}）。"
                "把「服装」去掉，或者把模型切成「V5 完整版」。")
        if refs:
            _say(f"[NAI 快捷出图] 带 {len(refs)} 张精确参考，按所选模型出图：{model_id}")

        defaults = models_catalog.get_default_params(model_id)
        cfg_scale = defaults["scale"]
        sampler_api = defaults["sampler"]

        # ---- 提示词：只有快捷词库的别名会被展开，其余原样发出 ----
        snippets_items = snippets.load() if snippets else []
        positive_expanded, pos_hits = snippets.expand(positive.strip(), snippets_items)
        negative_expanded, neg_hits = snippets.expand(negative.strip(), snippets_items)
        if pos_hits or neg_hits:
            _say("[NAI 快捷出图] 别名展开：" + " ／ ".join(
                [f"正面 {h}" for h in pos_hits] + [f"负面 {h}" for h in neg_hits]))

        prompt = positive_expanded      # 正面提示词原样发出，不追加任何官方质量词
        uc_base = models_catalog.get_uc_string(model_id, "无")
        full_negative = (uc_base + ", " + negative_expanded) if (uc_base and negative_expanded) \
            else (uc_base or negative_expanded)

        # ---- 参考图：组装成 multipart 文件块 + 日志 ----
        # img2img 是把参考图当起点去噪重画（构图/背景都会跟着变），
        # 精确参考是从图里提取"人物是谁 / 什么画风"再画一张新的 —— 这才是"照着人物画"。
        ref_files = {nai_api.director_ref_field(i): r["bytes"] for i, r in enumerate(refs)} or None
        for i, (name, pil) in enumerate(zip(deduped, ref_pils), 1):
            什么 = "服装参考" if 类型表[name] == "costume" else ref_type
            _say(f"[NAI 快捷出图] 精确参考 {i}/{len(refs)}：{name} {pil.width}x{pil.height}"
                  f"（{什么}／{类型表[name]}，强度={ref_strength:.2f} 保真度={ref_fidelity:.2f}）")
        if len(ref_names) > len(deduped):
            _say("[NAI 快捷出图] 两半选的是同一张图，只按一张发（不重复收参考费）")

        # ---- 分角色提示词（Character Prompts）----
        char_list = parse_characters(characters)
        if char_list:
            # 角色提示词里的别名也要展开（和正面词同一套词库）
            for c in char_list:
                expanded, hits = snippets.expand(c["prompt"], snippets_items) if snippets else (c["prompt"], [])
                if hits:
                    _say(f"[NAI 快捷出图] 角色提示词里的别名展开：{' ／ '.join(hits)}")
                    c["prompt"] = expanded
            limit = CHAR_LIMIT.get(model, 6)
            if len(char_list) > limit:
                _say(f"[NAI 快捷出图] 角色提示词 {len(char_list)} 个，{model} 最多 {limit} 个，"
                      f"只发前 {limit} 个")
                char_list = char_list[:limit]
            placed = sum(1 for c in char_list if c["x"] is not None)
            _say(f"[NAI 快捷出图] 角色提示词 {len(char_list)} 个"
                  f"（{placed} 个指定了位置）：" + " ／ ".join(
                      f"{c['prompt'][:24]}"
                      + (f"@({c['x']:.2f},{c['y']:.2f})" if c["x"] is not None else "@自动")
                      for c in char_list))

        # ---- 种子：0 = 每次随机 ----
        if not seed:
            seed = random.randint(0, 4294967295)
            _say(f"[NAI 快捷出图] 随机种子：{seed}（想复现就把它填进 seed 框）")

        # ---- Anlas 预估 ----
        # 官方文档：精确参考每张图额外 +5 Anlas，按参考图张数叠加（免费档也照收）。
        # 这笔钱之前没算进去，导致面板少报、余额判断也可能误判成"够"。
        ref_count = len(refs)
        ref_surcharge = 5 * ref_count
        est_plain = anlas.estimate_cost(width, height, steps, 1, opus=False)
        est_opus = anlas.estimate_cost(width, height, steps, 1, opus=True)
        est_plain["total"] += ref_surcharge
        est_opus["total"] += ref_surcharge
        if ref_surcharge:
            est_opus["opus_free"] = False      # 免的是基础费，参考费照收
        mode = f"精确参考×{ref_count}·{ref_type}" if refs else "随机画"
        _say(f"[NAI 快捷出图] {model_id} {width}x{height} steps={steps} cfg={cfg_scale} "
              f"seed={seed} {mode}")
        _say(f"[NAI 快捷出图] 预计消耗：非Opus {est_plain['total']} Anlas ｜ "
              f"Opus {est_opus['total']} Anlas"
              f"{'（首张免费）' if est_opus['opus_free'] else ''} ｜ 单张 {est_plain['per_image']}"
              + (f"（含精确参考 {ref_count} 张 +{ref_surcharge}）" if ref_surcharge else ""))
        if est_plain["over_cap"]:
            raise ValueError(f"参数过大：单张预估 {est_plain['per_image']} Anlas，"
                             f"超过官方 140 上限，服务器会拒绝出图。请降尺寸或步数。")

        # 发之前把提示词末尾打进日志：出图后能一眼看出到底有没有被加过东西
        _say(f"[NAI 快捷出图] 正面提示词 {len(prompt)} 字符，末尾：…"
              + prompt.replace("\n", "\\n")[-70:])

        payload = nai_api.build_payload(
            model_id, family,
            prompt=prompt, negative=full_negative,
            width=width, height=height, steps=int(steps), scale=cfg_scale,
            sampler=sampler_api, seed=int(seed), n_samples=1,
            uc_preset_id=models_catalog.UC_ID_V4PLUS.get("无", "none"),
            uc_preset_v3=models_catalog.UC_ID_V3.get("无", 4),
            quality_preset_id="none",      # 也不让服务器端注入质量词
            quality_toggle=False,
            cfg_rescale=0.0, noise_schedule="karras",
            smea=False, smea_dyn=False, variety_plus=False, decrisp=False,
            action="generate",
            refs=refs, ref_type=ref_type_api,
            ref_strength=float(ref_strength), ref_fidelity=float(ref_fidelity),
            characters=char_list,
        )

        # ---- 要扣费时先查余额，不够就取消（不扣）----
        # 注意：比的是「按你这个档位真正适用的价」。Opus 在 ≤1024x1024、≤28 步时免费，
        # 拿非 Opus 的价去比会把自己拦下来（曾经真的发生过）。
        client = nai_api.NovelAIClient(token.strip(), proxy.strip() or None,
                                       base_url=(api_base or "").strip() or None)
        if est_plain["total"] > 0:
            try:
                sub = client.subscription()
                bal = sub.get("anlas")
                unlimited = sub.get("anlas_unlimited")
                est, why = pick_estimate(est_plain, est_opus, sub)
                cost = est["total"]
                _say(f"[NAI 快捷出图] 账户：{sub.get('tier_name')} 订阅"
                      f"{'' if sub.get('active') else '（已过期）'}，余额："
                      f"{'无限（Opus）' if unlimited else bal}")
                if cost > 0:
                    _say(f"[NAI 快捷出图] 按 {why} 算：本次 {cost} Anlas")
                else:
                    _say(f"[NAI 快捷出图] 按 {why} 算：本次 0 Anlas"
                          f"（{'无限额度' if unlimited else '面积 ≤1024x1024、步数 ≤28，Opus 免费'}），不拦")
                if cost > 0 and not unlimited and isinstance(bal, int) and bal < cost:
                    raise ValueError(f"Anlas 余额不足：预计需要 {cost}，"
                                     f"当前 {bal}。已取消本次生成（未扣费）。")
            except nai_api.NAIError as e:
                if e.status == 401 or "余额不足" in str(e):
                    raise
                _say(f"[NAI 快捷出图] 余额查询跳过：{e}")

        pngs = client.generate(payload, attachments=ref_files)
        frames = []
        for png in pngs:
            frames.append(np.array(Image.open(io.BytesIO(png)).convert("RGB")).astype(np.float32) / 255.0)
        if not frames:
            raise RuntimeError("NovelAI 没有返回图片")
        _say(f"[NAI 快捷出图] 完成，共 {len(frames)} 张")
        _say(f"[NAI 快捷出图] 本次真实种子：{seed}（想复现就填进「种子」框）")

        # 原始 PNG 要原样带下去：NovelAI 把生成参数隐写在 alpha 通道里并带签名
        # （signed_hash），换成 IMAGE 张量再存就没了 —— convert("RGB") 那一步 alpha 就丢了，
        # 于是 novelai.net/inspect 认不出来。交给 NAISaveImage 原样落盘。
        meta = {"png": pngs[0], "seed": seed, "payload": payload}
        return {
            "ui": {"nai_seed": [seed]},
            "result": (torch.from_numpy(np.stack(frames)), meta),
        }


NODE_CLASS_MAPPINGS = {"NAIQuick": NAIQuick}
NODE_DISPLAY_NAME_MAPPINGS = {"NAIQuick": "NAI 快捷出图（精简版）"}
