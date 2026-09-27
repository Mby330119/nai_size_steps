"""保存 NovelAI 出图。

为什么要单独写一个，而不是用 ComfyUI 自带的 SaveImage：

1. SaveImage 会把整份提交参数写进 PNG 的 prompt 字段 —— 里面包含你的 NovelAI 令牌；
2. SaveImage 会重新编码图像，丢掉 NovelAI 藏在 alpha 通道里的隐写元数据（含 signed_hash
   签名），于是 novelai.net/inspect 认不出这是 NovelAI 出的图。

这个节点优先「原样写出官方 PNG」：一个字节都不改，alpha 里的隐写数据和签名都保住，
官方 inspect 能认，而且里面本来就没有令牌。只有拿不到原始 PNG 时才退回普通保存，
退回时也会把令牌抹掉。

文件名：`filename_prefix` 支持占位符（默认就用正面提示词命名）
    {positive}  正面提示词（会清洗成合法文件名，并按 Windows 路径上限自动截断）
    {seed}      本次真实种子
    用 / 分子文件夹，例如 `NAI/{positive}`
"""

import json
import os
import re

import numpy as np
from PIL import Image
from PIL.PngImagePlugin import PngInfo

import folder_paths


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
# 令牌长这样：pst- 后面一串（分享图片前必须抹掉）
_TOKEN_RE = re.compile(r"pst-[A-Za-z0-9_\-]{8,}")
_TOKEN_MASK = "（令牌已抹掉）"

# 官方 Comment 里会用到的字段，按我们提交的载荷挑出来写回去
_COMMENT_KEYS = ("prompt", "uc", "steps", "scale", "uncond_scale", "cfg_rescale", "seed",
                 "n_samples", "noise_schedule", "sampler", "sm", "sm_dyn",
                 "dynamic_thresholding", "skip_cfg_above_sigma", "legacy_v3_extend",
                 "strength", "noise", "width", "height")

# Windows 文件名里不能出现的字符（: 尤其重要，NAI 的权重语法 0.75::tag:: 里全是它）
_ILLEGAL = re.compile(r'[\\/:*?"<>|\x00-\x1f]')
# Windows 保留设备名，不能直接当文件名
_RESERVED = {"CON", "PRN", "AUX", "NUL",
             *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}

# Windows 全路径上限是 260（含结尾的空字符），这里留点余量给别的工具/同步软件
_MAX_PATH_LEN = 255
# 文件名里除了提示词还会追加 "_00001_.png"，这个后缀按 12 个字符预留
_NAME_SUFFIX_LEN = 12


def _mask_tokens(text):
    return _TOKEN_RE.sub(_TOKEN_MASK, text)


def _safe_text(text):
    """把提示词压成一行可读文本（还没做长度限制）。"""
    s = _ILLEGAL.sub("_", text)
    s = re.sub(r"\s+", " ", s)             # 换行、连续空白 → 一个空格
    s = re.sub(r"(\s*,\s*)+", ", ", s)     # 逗号周围的空白规整
    s = re.sub(r"_{2,}", "_", s)           # 连续的 _ 合成一个
    return s.strip(" ._-,")


def _safe_component(text, limit):
    """整段提示词 → 合法且不超长的文件名。"""
    s = _safe_text(text)
    if not s:
        return "nai"
    s = s[:limit].strip(" ._-,")           # 截断后结尾可能剩空格/点，Windows 不允许
    if not s:
        return "nai"
    if s.upper() in _RESERVED:
        s = "_" + s
    return s


# 旧默认值升级：以前默认是固定名字 nai_00001.png，现在默认用正面提示词命名。
# 工作流里还存着旧默认值的，直接按新行为走，省得每个人手动去改那个框。
_LEGACY_PREFIXES = {"nai", "NAI/nai", "NAI\\nai"}
_NEW_PREFIX = "NAI/{positive}"


class NAISaveImage:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "filename_prefix": ("STRING", {"default": "NAI/{positive}",
                                                "display_name": "文件名前缀",
                                                "tooltip": "{positive}=正面提示词，{seed}=本次种子；"
                                                           "用 / 分子文件夹"}),
            },
            "optional": {
                "nai": ("NAI_PNG", {"tooltip": "接「NAI 快捷出图」的第二个输出，"
                                               "原样保存官方 PNG（保住隐写元数据和签名）"}),
            },
            "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "save"
    CATEGORY = "NovelAI"
    DESCRIPTION = ("保存 NovelAI 出图：优先原样写出官方 PNG（alpha 里的隐写元数据 + 签名都保住，"
                   "novelai.net/inspect 认得），并且不把令牌写进文件。文件名默认用正面提示词，"
                   "按 Windows 路径上限自动截断。")

    def save(self, images, filename_prefix="NAI/{positive}", nai=None, prompt=None,
             extra_pnginfo=None):
        raw = nai.get("png") if isinstance(nai, dict) else None
        seed = nai.get("seed") if isinstance(nai, dict) else None
        folder, name = self._resolve_target(filename_prefix, self._positive_from(prompt), seed)

        results = []
        for image in images:
            path = self._next_path(folder, name)
            if raw:
                # 原样落盘：改一个字节都会让签名校验失败
                with open(path, "wb") as f:
                    f.write(raw)
            else:
                self._save_tensor(image, path, nai, prompt, extra_pnginfo)
            results.append({"filename": os.path.basename(path),
                            "subfolder": os.path.relpath(folder,
                                                         folder_paths.get_output_directory()),
                            "type": "output"})
        _say(f"[NAI 保存] 已存 {len(results)} 张到 {folder}"
              f"{'（官方 PNG 原样保存）' if raw else '（普通保存：没有原始 PNG，元数据只能尽力补）'}")
        _say(f"[NAI 保存] 文件名：{os.path.basename(path)}（{len(path)} 字符，上限 {_MAX_PATH_LEN}）")
        return {"ui": {"images": results}}

    @staticmethod
    def _positive_from(api_prompt):
        """从提交参数里找正面提示词（NAI 精简版 / 官方版都认）。"""
        if not isinstance(api_prompt, dict):
            return ""
        for node in api_prompt.values():
            if not isinstance(node, dict):
                continue
            inputs = node.get("inputs", {})
            for key in ("positive", "positive_text"):
                value = inputs.get(key)
                if isinstance(value, str) and value.strip():
                    return value
        return ""

    @staticmethod
    def _resolve_target(template, positive, seed):
        """算出输出目录和纯文件名（不含编号）。长度按 Windows 路径上限倒推。"""
        template = str(template or "").strip()
        if template in _LEGACY_PREFIXES:
            template = _NEW_PREFIX
        if not template:
            template = _NEW_PREFIX
        parts = [p for p in template.replace("\\", "/").split("/") if p not in ("", ".")]
        folder_parts = [_safe_component(p, 60) for p in parts[:-1]]
        name_tpl = parts[-1] if parts else "{positive}"

        folder = os.path.join(folder_paths.get_output_directory(), *folder_parts)
        os.makedirs(folder, exist_ok=True)

        # 提示词能用多长，取决于"目录 + 后缀"占掉多少 —— 按 Windows 全路径上限倒推
        room = _MAX_PATH_LEN - len(folder) - 1 - _NAME_SUFFIX_LEN
        budget = max(8, room)
        filled = name_tpl.replace("{positive}", _safe_text(positive))
        filled = filled.replace("{seed}", "" if seed is None else str(seed))
        return folder, _safe_component(filled, budget)

    @staticmethod
    def _next_path(folder, name):
        """同名就往后排号，绝不覆盖已有图片。"""
        for i in range(1, 100000):
            path = os.path.join(folder, f"{name}_{i:05}_.png")
            if not os.path.exists(path):
                return path
        raise RuntimeError(f"文件名用尽：{name}")

    @staticmethod
    def _save_tensor(image, path, nai, prompt, extra_pnginfo):
        """没有原始 PNG 时的退路：自己拼一份 NovelAI 风格的元数据，并把令牌抹掉。"""
        payload = nai.get("payload") if isinstance(nai, dict) else None
        payload = payload if isinstance(payload, dict) else {}
        comment = {k: payload[k] for k in _COMMENT_KEYS if k in payload}
        comment["version"] = 1
        positive = payload.get("prompt", "")
        negative = payload.get("uc", "")
        comment["v4_prompt"] = {"caption": {"base_caption": positive, "char_captions": []},
                                "use_coords": False, "use_order": False}
        comment["v4_negative_prompt"] = {"caption": {"base_caption": negative, "char_captions": []}}

        meta = PngInfo()
        meta.add_text("Title", "NovelAI generated image")
        meta.add_text("Description", positive)
        meta.add_text("Software", "NovelAI")
        meta.add_text("Source", "NovelAI Diffusion")
        meta.add_text("Comment", json.dumps(comment, ensure_ascii=False))
        # ComfyUI 自己那两个字段照旧写，方便把图拖回来还原工作流 —— 但令牌必须抹掉
        if prompt is not None:
            meta.add_text("prompt", _mask_tokens(json.dumps(prompt, ensure_ascii=False)))
        if extra_pnginfo and "workflow" in extra_pnginfo:
            meta.add_text("workflow", _mask_tokens(json.dumps(extra_pnginfo["workflow"],
                                                              ensure_ascii=False)))

        arr = 255.0 * image.cpu().numpy()
        Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).save(path, pnginfo=meta,
                                                                   compress_level=4)


NODE_CLASS_MAPPINGS = {"NAISaveImage": NAISaveImage}
NODE_DISPLAY_NAME_MAPPINGS = {"NAISaveImage": "保存图片（NAI，不带令牌）"}
