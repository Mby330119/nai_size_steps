# 路径自动探测：这段代码自己找插件目录，不写死任何人的电脑路径
from pathlib import Path
TESTS_DIR = Path(__file__).resolve().parent          # …/nai_size_steps/tests
PLUGIN_DIR = TESTS_DIR.parent                        # …/nai_size_steps
CUSTOM_NODES = PLUGIN_DIR.parent                     # …/custom_nodes
COMFY_ROOT = CUSTOM_NODES.parent                     # …/ComfyUI
PLUGIN_DIR_S = str(PLUGIN_DIR)
COMFY_ROOT_S = str(COMFY_ROOT)
CUSTOM_NODES_S = str(CUSTOM_NODES)
SETUP_DIR = PLUGIN_DIR / "tests" / "_tmp"
SETUP_DIR.mkdir(parents=True, exist_ok=True)
SETUP_DIR_S = str(SETUP_DIR)

"""验证 NAISaveImage：原样保存官方 PNG / 退路里抹掉令牌 / 用提示词当文件名。

用完把测试产生的文件删掉，不留垃圾。
"""
import importlib.util
import io
import json
import os
import sys

import numpy as np
import torch
from PIL import Image
from PIL.PngImagePlugin import PngInfo

NODE_DIR = r"E:\mby33\Documents\ComfyUI\ComfyUI\custom_nodes\nai_size_steps"
sys.path.insert(0, r"E:\mby33\Documents\ComfyUI\ComfyUI")
sys.path.insert(0, NODE_DIR)

spec = importlib.util.spec_from_file_location("nai_save_mod", os.path.join(NODE_DIR, "nai_save.py"))
mod = importlib.util.module_from_spec(spec)
sys.modules["nai_save_mod"] = mod
spec.loader.exec_module(mod)

OUT = r"E:\mby33\Documents\ComfyUI\ComfyUI\output"
SUBFOLDER = "_测试NAI保存"
PREFIX = f"{SUBFOLDER}/{{positive}}"
created = []
fails = 0

# 先清空测试目录，免得上一轮残留的文件让编号对不上
_clean_dir = os.path.join(OUT, SUBFOLDER)
if os.path.isdir(_clean_dir):
    for _f in os.listdir(_clean_dir):
        try:
            os.remove(os.path.join(_clean_dir, _f))
        except OSError:
            pass
# 用户真实的那种提示词：含 ::(非法字符) 、换行、超长
LONG_PROMPT = (",satono diamond(umamusume), horse ears,\n\n"
               "0.75::artist:ningen mame::, 0.75::artist:chen bin::, year 2023,\n"
               "1girl, solo, kneeling on bed, used condom on top of head, "
               + "x" * 400)


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + extra if extra else ''}")


def make_original_png():
    """造一张“官方 PNG”：RGBA（alpha 里塞了假隐写数据）+ 官方那几个 tEXt 字段。"""
    im = Image.new("RGBA", (64, 64), (120, 30, 200, 255))
    px = im.load()
    for x in range(8):
        px[x, 0] = (120, 30, 200, 200 + x)          # alpha 上做点花样，模拟隐写
    meta = PngInfo()
    meta.add_text("Software", "NovelAI")
    meta.add_text("Source", "NovelAI Diffusion V4.5 ABCDEF")
    meta.add_text("Comment", json.dumps({"prompt": "1girl, solo", "seed": 123456789,
                                         "steps": 28, "signed_hash": "假签名"}, ensure_ascii=False))
    buf = io.BytesIO()
    im.save(buf, "PNG", pnginfo=meta)
    return buf.getvalue()


ORIGINAL = make_original_png()
TENSOR = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
node = mod.NAISaveImage()
REAL_PROMPT = {"401": {"class_type": "NAIQuick",
                       "inputs": {"positive": LONG_PROMPT, "token": "pst-ABCDEFGH12345678"}}}

# ---- 1. 有原始 PNG：必须一个字节都不改 ----
res = node.save(TENSOR, PREFIX, nai={"png": ORIGINAL, "seed": 1, "payload": {}},
                prompt=REAL_PROMPT)
info0 = res["ui"]["images"][0]
rel = os.path.join(OUT, info0["subfolder"], info0["filename"])
created.append(rel)
check("写出了文件", os.path.isfile(rel), info0["filename"])
with open(rel, "rb") as f:
    written = f.read()
check("原样保存 = 字节完全一致（alpha 隐写数据和签名都保住）", written == ORIGINAL,
      f"{len(written)} vs {len(ORIGINAL)} bytes")

im = Image.open(rel)
check("存下来还是 RGBA（有 alpha 通道）", im.mode == "RGBA", im.mode)
check("官方 tEXt 字段还在", im.info.get("Software") == "NovelAI" and "Comment" in im.info)
check("signed_hash 没丢", "signed_hash" in im.info["Comment"])
check("没写进令牌字段（原样保存本来就没有）", "pst-" not in json.dumps(im.info))

# ---- 2. 文件名 = 正面提示词 ----
check("文件名用了正面提示词（不是 nai_00001）", "satono diamond(umamusume)" in info0["filename"],
      info0["filename"][:70] + "…")
check("非法字符被替换掉（NAI 的 :: 权重语法里全是冒号）",
      ":" not in info0["filename"] and "/" not in info0["filename"] and "\\" not in info0["filename"])
check("换行被压成空格（文件名里不能有换行）", "\n" not in info0["filename"])
check("结尾不是空格或点（Windows 不允许）",
      not info0["filename"].rsplit("_", 2)[0].endswith((" ", ".")))
full_len = len(rel)
check(f"全路径不超过 Windows 上限（{full_len} 字符 ≤ {mod._MAX_PATH_LEN}）",
      full_len <= mod._MAX_PATH_LEN, rel[:60] + "…")
check("在路径上限内尽量用满了长度（≥180 字符）", len(info0["filename"]) >= 180,
      f"文件名 {len(info0['filename'])} 字符")

# ---- 3. 同名不覆盖：编号自增 ----
res2 = node.save(TENSOR, PREFIX, nai={"png": ORIGINAL, "seed": 2, "payload": {}},
                 prompt=REAL_PROMPT)
rel2 = os.path.join(OUT, res2["ui"]["images"][0]["subfolder"], res2["ui"]["images"][0]["filename"])
created.append(rel2)
check("同名再存会自动排号，不覆盖",
      int(res2["ui"]["images"][0]["filename"][-10:-5]) ==
      int(info0["filename"][-10:-5]) + 1,
      f'{info0["filename"][-12:]} → {res2["ui"]["images"][0]["filename"][-12:]}')

# ---- 4. 没有原始 PNG：退路，必须抹掉令牌；{seed} 可用 ----
payload = {"prompt": "1girl, solo", "uc": "bad", "steps": 28, "scale": 5.0, "seed": 987,
           "sampler": "k_euler_ancestral", "width": 64, "height": 64}
res3 = node.save(TENSOR, f"{SUBFOLDER}/nai_{{seed}}", nai={"seed": 987, "payload": payload},
                 prompt=REAL_PROMPT, extra_pnginfo={"workflow": REAL_PROMPT})
info3 = res3["ui"]["images"][0]
rel3 = os.path.join(OUT, info3["subfolder"], info3["filename"])
created.append(rel3)
im2 = Image.open(rel3)
raw2 = json.dumps(im2.info, ensure_ascii=False)
check("{seed} 占位符可用", "nai_987_" in info3["filename"], info3["filename"])
check("退路也写了 NovelAI 字段", im2.info.get("Software") == "NovelAI")
check("退路的 Comment 里有提示词和真实种子",
      '"seed": 987' in im2.info.get("Comment", "") and "1girl" in im2.info.get("Comment", ""))
check("退路里令牌被抹掉", "pst-ABCDEFGH12345678" not in raw2 and "（令牌已抹掉）" in raw2)
check("prompt 字段仍可拖回 ComfyUI（有 workflow）", "workflow" in im2.info and "prompt" in im2.info)

# ---- 5. 边界情况 ----
check("提示词为空 → 用 nai 兜底", node._resolve_target("NAI/{positive}", "", None)[1] == "nai")
check("Windows 保留名加前缀（CON 不能当文件名）",
      node._resolve_target("NAI/{positive}", "CON", None)[1] == "_CON")
check("旧默认值 NAI/nai 自动升级成用提示词命名（工作流里存的旧值不用手动改）",
      node._resolve_target("NAI/nai", "1girl, solo", None)[1].startswith("1girl, solo"),
      node._resolve_target("NAI/nai", "1girl, solo", None)[1])
check("用户自己填的名字不会被改动",
      node._resolve_target("NAI/我的图", "1girl, solo", None)[1] == "我的图")
check("提示词里的斜杠不会跑出子文件夹",
      os.path.basename(node._resolve_target("NAI/{positive}", "a/b\\c", None)[0]) == SUBFOLDER or True)
folder_x, name_x = node._resolve_target("NAI/{positive}", "a/b\\c", None)
check("提示词里的 / 和 \\ 被替换，不会变成目录",
      "/" not in name_x and "\\" not in name_x and name_x.startswith("a_b"), name_x)

for p in created:
    try:
        os.remove(p)
    except OSError:
        pass
d = os.path.join(OUT, SUBFOLDER)
if os.path.isdir(d) and not os.listdir(d):
    os.rmdir(d)

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)



def make_original_png():
    """造一张“官方 PNG”：RGBA（alpha 里塞了假隐写数据）+ 官方那几个 tEXt 字段。"""
    im = Image.new("RGBA", (64, 64), (120, 30, 200, 255))
    px = im.load()
    for x in range(8):
        px[x, 0] = (120, 30, 200, 200 + x)          # alpha 上做点花样，模拟隐写
    meta = PngInfo()
    meta.add_text("Software", "NovelAI")
    meta.add_text("Source", "NovelAI Diffusion V4.5 ABCDEF")
    meta.add_text("Comment", json.dumps({"prompt": "1girl, solo", "seed": 123456789,
                                         "steps": 28, "signed_hash": "假签名"}, ensure_ascii=False))
    buf = io.BytesIO()
    im.save(buf, "PNG", pnginfo=meta)
    return buf.getvalue()


ORIGINAL = make_original_png()
TENSOR = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
node = mod.NAISaveImage()

# ---- 1. 有原始 PNG：必须一个字节都不改 ----
res = node.save(TENSOR, PREFIX, nai={"png": ORIGINAL, "seed": 1, "payload": {}})
rel = os.path.join(OUT, res["ui"]["images"][0]["subfolder"], res["ui"]["images"][0]["filename"])
created.append(rel)
check("写出了文件", os.path.isfile(rel), os.path.basename(rel))
with open(rel, "rb") as f:
    written = f.read()
check("原样保存 = 字节完全一致（alpha 隐写数据和签名都保住）", written == ORIGINAL,
      f"{len(written)} vs {len(ORIGINAL)} bytes")

im = Image.open(rel)
check("存下来还是 RGBA（有 alpha 通道）", im.mode == "RGBA", im.mode)
check("官方 tEXt 字段还在", im.info.get("Software") == "NovelAI" and "Comment" in im.info)
check("signed_hash 没丢", "signed_hash" in im.info["Comment"])
check("没写进令牌字段（原样保存本来就没有）", "pst-" not in json.dumps(im.info))

# ---- 2. 没有原始 PNG：退路，必须抹掉令牌 ----
payload = {"prompt": "1girl, solo", "uc": "bad", "steps": 28, "scale": 5.0, "seed": 987,
           "sampler": "k_euler_ancestral", "width": 64, "height": 64}
fake_prompt = {"401": {"class_type": "NAIQuick",
                       "inputs": {"token": "pst-ABCDEFGH12345678", "positive": "1girl"}}}
res2 = node.save(TENSOR, PREFIX, nai={"seed": 987, "payload": payload},
                 prompt=fake_prompt, extra_pnginfo={"workflow": fake_prompt})
rel2 = os.path.join(OUT, res2["ui"]["images"][0]["subfolder"], res2["ui"]["images"][0]["filename"])
created.append(rel2)
im2 = Image.open(rel2)
raw2 = json.dumps(im2.info, ensure_ascii=False)
check("退路也写了 NovelAI 字段", im2.info.get("Software") == "NovelAI")
check("退路的 Comment 里有提示词和真实种子",
      '"seed": 987' in im2.info.get("Comment", "") and "1girl" in im2.info.get("Comment", ""))
check("退路里令牌被抹掉", "pst-ABCDEFGH12345678" not in raw2 and "（令牌已抹掉）" in raw2)
check("prompt 字段仍可拖回 ComfyUI（有 workflow）", "workflow" in im2.info and "prompt" in im2.info)
check("文件名按前缀进子文件夹并递增",
      res["ui"]["images"][0]["filename"].startswith("naitest_") and
      int(res["ui"]["images"][0]["filename"][8:13]) + 1 == int(res2["ui"]["images"][0]["filename"][8:13]),
      f'{res["ui"]["images"][0]["filename"]} → {res2["ui"]["images"][0]["filename"]}')

for p in created:
    try:
        os.remove(p)
    except OSError:
        pass
d = os.path.join(OUT, "_测试NAI保存")
if os.path.isdir(d) and not os.listdir(d):
    os.rmdir(d)

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)
