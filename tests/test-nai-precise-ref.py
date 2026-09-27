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

"""验证「精确参考（Precise Reference）」这条路的载荷拼得对不对。

做法：把 NovelAIClient 换成假的（不联网），直接调节点的 run()，
把发出去的载荷抓下来逐字段检查 —— 字段名和形状必须和官方出图元数据一致。
"""
import importlib.util
import contextlib
import io
import json
import os
import sys

from PIL import Image

NODE_DIR = r"E:\mby33\Documents\ComfyUI\ComfyUI\custom_nodes\nai_size_steps"
sys.path.insert(0, r"E:\mby33\Documents\ComfyUI\ComfyUI")

spec = importlib.util.spec_from_file_location("nai_quick_mod", os.path.join(NODE_DIR, "nai_quick.py"))
nq = importlib.util.module_from_spec(spec)
sys.modules["nai_quick_mod"] = nq
spec.loader.exec_module(nq)

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + extra if extra else ''}")


def fake_png(size=(48, 64)):
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 40, 90)).save(buf, "PNG")
    return buf.getvalue()


CAPTURED = {}


class FakeClient:
    """假客户端：不联网，把载荷和附件记下来。"""

    def __init__(self, token, proxy=None, **kw):
        CAPTURED["token"] = token

    def subscription(self):
        return {"tier_name": "Opus", "active": True, "anlas": -1, "anlas_unlimited": True}

    def generate(self, payload, attachments=None):
        CAPTURED["payload"] = payload
        CAPTURED["attachments"] = attachments
        return [fake_png()]


nq.nai_api.NovelAIClient = FakeClient
# 假参考图：两张不同尺寸/颜色，才能验出「发的是哪一张」「贴黑底不拉伸」
#   ref.png  4:5 竖（和官方三种画布比例都不一样）／ref2.png 5:4 横
REFS = {
    "ref.png": Image.new("RGB", (80, 100), (10, 200, 10)),
    "ref2.png": Image.new("RGB", (100, 80), (240, 30, 30)),
}
nq._load_reference = lambda name: REFS.get(name, Image.new("RGB", (80, 100), (10, 200, 10)))

NODE = nq.NAIQuick()
BASE = dict(token="pst-test", proxy="", model="V4.5 完整版", positive="1girl, solo",
            negative="", size_tier="常规图", size_direction="竖图", follow_reference=True,
            steps=28, reference="ref.png", ref_strength=1.0, seed=12345,
            ref_type="角色", ref_fidelity=1.0)


def run(**over):
    args = {**BASE, **over}
    CAPTURED.clear()
    nq.NAIQuick.run(NODE, **args)
    return CAPTURED["payload"]


# ---- 1) 精确参考：字段名与形状 ----
p = run()
params = p["parameters"]
check("action 是 generate（不再走 img2img）", p["action"] == "generate", p["action"])
check("载荷里没有 img2img 的 image/strength 字段",
      "image" not in params and "strength" not in params,
      f"image={'image' in params} strength={'strength' in params}")

for field in ("director_reference_images", "director_reference_descriptions",
              "director_reference_strength_values", "director_reference_secondary_strength_values",
              "director_reference_information_extracted"):
    check(f"有字段 {field}", field in params)

check("images 里放的是文件块的名字（图体走 multipart，不能放 base64）",
      params["director_reference_images"] == ["director_reference_0"],
      str(params["director_reference_images"]))

files = CAPTURED.get("attachments") or {}
check("参考图作为 multipart 文件块上传（名字和 images 对得上）",
      "director_reference_0" in files and files["director_reference_0"][:8] == b"\x89PNG\r\n\x1a\n",
      f"块={list(files)} 头={files.get('director_reference_0', b'')[:8]!r}")

desc = params["director_reference_descriptions"][0]
check("参考类型走 descriptions[0].caption.base_caption",
      desc["caption"]["base_caption"] == "character", json.dumps(desc, ensure_ascii=False)[:90])
check("descriptions 形状和官方一致（char_captions + legacy_uc）",
      desc["caption"]["char_captions"] == [] and desc["legacy_uc"] is False)
check("参考强度进 strength_values[]", params["director_reference_strength_values"] == [1.0],
      str(params["director_reference_strength_values"]))
check("information_extracted 固定 1.0（官方只接受这个值）",
      params["director_reference_information_extracted"] == [1.0],
      str(params["director_reference_information_extracted"]))
check("保真度 1.0 → secondary_strength_values 0.0（官方 SDK 里 secondary 就叫 Fidelity）",
      params["director_reference_secondary_strength_values"] == [0.0],
      str(params["director_reference_secondary_strength_values"]))

# 参考图必须贴成官方那三种画布之一（等比缩放后居中放黑底）
ref_png = files.get("director_reference_0")
canvas = Image.open(io.BytesIO(ref_png)) if ref_png else None
check("参考图被贴成官方画布尺寸（按比例差最近的一种）",
      canvas is not None and (canvas.width, canvas.height) in nq.nai_api.DIRECTOR_REF_SIZES,
      f"{canvas.width}x{canvas.height}" if canvas else "没有附件")
check("参考图没被拉伸（左右补黑边，中心还是原图色）",
      canvas is not None and canvas.getpixel((2, 2)) == (0, 0, 0)
      and canvas.getpixel((canvas.width // 2, canvas.height // 2)) == (10, 200, 10),
      "边缘黑色 / 中心原图色" if canvas else "没有附件")

# ---- 2) 参考类型映射 ----
for label, expect in (("角色", "character"), ("风格", "style"), ("角色+风格", "character&style")):
    q = run(ref_type=label)
    got = q["parameters"]["director_reference_descriptions"][0]["caption"]["base_caption"]
    check(f"参考类型「{label}」→ {expect}", got == expect, got)

# ---- 3) 两个滑杆真的传下去了 ----
q = run(ref_strength=0.35, ref_fidelity=0.8)
check("参考强度滑杆生效", q["parameters"]["director_reference_strength_values"] == [0.35])
check("保真度滑杆生效（0.8 → secondary 0.2）",
      abs(q["parameters"]["director_reference_secondary_strength_values"][0] - 0.2) < 1e-9,
      str(q["parameters"]["director_reference_secondary_strength_values"]))
check("保真度不会漏进 information_extracted（那边必须是 1.0）",
      q["parameters"]["director_reference_information_extracted"] == [1.0])

# ---- 3.5) 模型：精确参考只支持 V4.5，选 V5 时自动落回 V4.5 ----
q = run(model="V5 完整版")
check("模型选 V5 + 有参考图 → 自动改用 V4.5 完整版",
      q["model"] == "nai-diffusion-4-5-full", q["model"])
q = run(model="V5 策展版")
check("模型选 V5 策展版 + 有参考图 → 自动改用 V4.5 策展版",
      q["model"] == "nai-diffusion-4-5-curated", q["model"])
q = run(model="V5 完整版", reference=nq.NO_REFERENCE)
check("不带参考图时 V5 照旧（不擅自换模型）",
      q["model"] == "nai-diffusion-5-full", q["model"])

# ---- 4) 不传参考图时，一个 director 字段都不该有 ----
q = run(reference=nq.NO_REFERENCE)
check("不传参考图 → 没有任何 director_reference_* 字段",
      not any(k.startswith("director_reference") for k in q["parameters"]),
      str([k for k in q["parameters"] if k.startswith("director")]))
check("不传参考图时行动画仍是随机画", q["action"] == "generate")

# ---- 5) 参考图比例跟随仍然有效（2:3 竖图 → 常规竖 832x1216）----
check("跟随参考图比例仍然生效（80x100 → 832x1216）",
      q["parameters"]["width"] == 832 and q["parameters"]["height"] == 1216,
      f'{q["parameters"]["width"]}x{q["parameters"]["height"]}')

# 关掉跟随后方向按钮说了算（之前的表现是"点横图/方图都没用，永远竖图"）
q = run(follow_reference=False, size_direction="横图")
check("关掉跟随后点「横图」→ 1216x832",
      (q["parameters"]["width"], q["parameters"]["height"]) == (1216, 832),
      f'{q["parameters"]["width"]}x{q["parameters"]["height"]}')
q = run(follow_reference=False, size_direction="方图")
check("关掉跟随后点「方图」→ 1024x1024",
      (q["parameters"]["width"], q["parameters"]["height"]) == (1024, 1024),
      f'{q["parameters"]["width"]}x{q["parameters"]["height"]}')
q = run(follow_reference=False, size_direction="横图", reference=nq.NO_REFERENCE)
check("不用参考图时横图照旧（这条一直是好的）",
      (q["parameters"]["width"], q["parameters"]["height"]) == (1216, 832),
      f'{q["parameters"]["width"]}x{q["parameters"]["height"]}')

# ---- 6) multipart 体拼得对（JSON 走 request 块，图走文件块）----
body = nq.nai_api._multipart(b'{"a": 1}', {"director_reference_0": b"PNGDATA"}, "BOUND")
check("request 块带文件名和 JSON 类型",
      b'name="request"; filename="request.json"' in body and b"Content-Type: application/json" in body)
check("图片块名字/类型正确",
      b'name="director_reference_0"; filename="director_reference_0.png"' in body
      and b"Content-Type: image/png" in body)
check("原始字节没被改写，结尾边界正确",
      b'{"a": 1}' in body and b"PNGDATA" in body and body.endswith(b"--BOUND--\r\n"))

# ---- 7) 两张参考图（界面里那行按钮一分为二：图1 / 图2）----
def run2(**over):
    """跑一次并把附件、日志一起交出来（参考费写在日志里）。"""
    args = {**BASE, **over}
    CAPTURED.clear()
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        nq.NAIQuick.run(NODE, **args)
    return CAPTURED["payload"], CAPTURED.get("attachments") or {}, buf.getvalue()


def canvas_of(files, field):
    return Image.open(io.BytesIO(files[field])) if field in files else None


p2, f2, log2 = run2(reference="ref.png", reference2="ref2.png")
prm2 = p2["parameters"]
check("两张参考图 → images 里两个文件块名",
      prm2["director_reference_images"] == ["director_reference_0", "director_reference_1"],
      str(prm2["director_reference_images"]))
check("两个文件块都真的上传了（都是真 PNG）",
      set(f2) == {"director_reference_0", "director_reference_1"}
      and all(v[:8] == b"\x89PNG\r\n\x1a\n" for v in f2.values()),
      f"块={sorted(f2)}")
check("强度 / 保真度 / 信息量三个数组都是两条",
      prm2["director_reference_strength_values"] == [1.0, 1.0]
      and prm2["director_reference_secondary_strength_values"] == [0.0, 0.0]
      and prm2["director_reference_information_extracted"] == [1.0, 1.0],
      str([prm2["director_reference_strength_values"],
           prm2["director_reference_secondary_strength_values"],
           prm2["director_reference_information_extracted"]]))
check("descriptions 也是两条，参考类型一致",
      len(prm2["director_reference_descriptions"]) == 2
      and all(d["caption"]["base_caption"] == "character"
              for d in prm2["director_reference_descriptions"]))
c1, c2 = canvas_of(f2, "director_reference_0"), canvas_of(f2, "director_reference_1")
check("两个文件块各是各的图（第 1 张绿、第 2 张红）",
      c1 is not None and c2 is not None
      and c1.getpixel((c1.width // 2, c1.height // 2)) == (10, 200, 10)
      and c2.getpixel((c2.width // 2, c2.height // 2)) == (240, 30, 30),
      f"第1张={c1.getpixel((c1.width // 2, c1.height // 2)) if c1 else None} "
      f"第2张={c2.getpixel((c2.width // 2, c2.height // 2)) if c2 else None}")
check("两张都贴成官方画布（横竖各一张）",
      c1 is not None and c2 is not None
      and (c1.width, c1.height) in nq.nai_api.DIRECTOR_REF_SIZES
      and (c2.width, c2.height) in nq.nai_api.DIRECTOR_REF_SIZES
      and c2.width > c2.height,
      f"{c1.width}x{c1.height} / {c2.width}x{c2.height}")
check("参考费按 2 张算（日志写 精确参考×2 和 +10）",
      "精确参考×2" in log2 and "含精确参考 2 张 +10" in log2,
      " ｜ ".join(l for l in log2.splitlines() if "Anlas" in l))

# 只填图2（左半留空）：用那一张，但不能留空洞
p3, f3, log3 = run2(reference=nq.NO_REFERENCE, reference2="ref2.png")
check("只填图2 → 只发一张，名字仍然从 0 开始（没有空洞）",
      p3["parameters"]["director_reference_images"] == ["director_reference_0"]
      and set(f3) == {"director_reference_0"},
      str(sorted(f3)))
c3 = canvas_of(f3, "director_reference_0")
check("只填图2 时发出去的是图2那张（红色）",
      c3 is not None and c3.getpixel((c3.width // 2, c3.height // 2)) == (240, 30, 30),
      f"{c3.width}x{c3.height}" if c3 else "没有附件")
check("只填图2 时参考费按 1 张算（+5）",
      "精确参考×1" in log3 and "含精确参考 1 张 +5" in log3,
      " ｜ ".join(l for l in log3.splitlines() if "Anlas" in l))

# 两半选同一张：只发一次，不重复扣费
p4, f4, log4 = run2(reference="ref.png", reference2="ref.png")
check("两半选同一张图 → 只发一次（不重复收 +5）",
      p4["parameters"]["director_reference_images"] == ["director_reference_0"]
      and set(f4) == {"director_reference_0"}
      and "含精确参考 1 张 +5" in log4 and "+10" not in log4,
      str(p4["parameters"]["director_reference_images"]))

# 老工作流（工作流文件里没有第二个参考图控件值）：照旧一张
p5, f5, log5 = run2()
check("老工作流只有一个参考图时照旧一张",
      p5["parameters"]["director_reference_images"] == ["director_reference_0"]
      and "含精确参考 1 张 +5" in log5)

# 两张参考图 + 关掉跟随时，方向按钮仍说了算
p6 = run2(reference="ref.png", reference2="ref2.png", follow_reference=False,
          size_direction="方图")[0]["parameters"]
check("两张参考图 + 关掉跟随 → 方向按钮说了算（方图 1024x1024）",
      (p6["width"], p6["height"]) == (1024, 1024), f'{p6["width"]}x{p6["height"]}')

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)
