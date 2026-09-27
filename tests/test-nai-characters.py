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

"""验证「分角色提示词（Character Prompts）」：解析格式 + 载荷形状 + 节点透传。

做法和 test-nai-precise-ref.py 一样：把 NovelAIClient 换成假的（不联网），
直接调节点的 run()，把发出去的载荷抓下来逐字段检查。
"""
import importlib.util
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
    Image.new("RGB", size, (30, 60, 200)).save(buf, "PNG")
    return buf.getvalue()


CAPTURED = {}


class FakeClient:
    def __init__(self, token, proxy=None, **kw):
        pass

    def subscription(self):
        return {"tier_name": "Opus", "active": True, "anlas": 9999, "anlas_unlimited": False}

    def generate(self, payload, attachments=None):
        CAPTURED["payload"] = payload
        return [fake_png()]


nq.nai_api.NovelAIClient = FakeClient

NODE = nq.NAIQuick()
BASE = dict(token="pst-test", proxy="", model="V4.5 完整版", positive="2people, indoor",
            negative="low quality", size_tier="常规图", size_direction="竖图",
            follow_reference=True, steps=28, reference=nq.NO_REFERENCE, ref_strength=1.0,
            seed=12345, ref_type="角色", ref_fidelity=1.0, characters="")


def run(**over):
    args = {**BASE, **over}
    CAPTURED.clear()
    nq.NAIQuick.run(NODE, **args)
    return CAPTURED["payload"]


# ---- 1) 文本格式解析 ----
c = nq.parse_characters("1girl, blue hair | 0.3,0.5\n1boy, black hair | 0.7,0.5")
check("两行两角色，坐标都对", len(c) == 2 and c[0]["x"] == 0.3 and c[1]["y"] == 0.5,
      json.dumps(c, ensure_ascii=False))

c = nq.parse_characters("1girl | 0.25\n1boy")
check("只写一个坐标 → y 默认 0.5；不写坐标 → 交给官方自动排",
      c[0]["x"] == 0.25 and c[0]["y"] == 0.5 and c[1]["x"] is None,
      json.dumps(c, ensure_ascii=False))

c = nq.parse_characters("1girl ｜ ０.3，0.5")
check("全角分隔符/全角逗号/全角数字都能认（中文输入法常见）",
      len(c) == 1 and c[0]["x"] == 0.3 and c[0]["y"] == 0.5, json.dumps(c, ensure_ascii=False))

c = nq.parse_characters("1girl | 0.3,0.5 | low quality, bad hands")
check("第三段是角色专属负面词", c[0]["negative"] == "low quality, bad hands", c[0]["negative"])

c = nq.parse_characters("# 注释行\n\n1girl | 0.4,0.4\n   \n1boy")
check("注释和空行被忽略", len(c) == 2 and c[0]["prompt"] == "1girl", json.dumps(c, ensure_ascii=False))

c = nq.parse_characters("1girl | abc,xyz")
check("坐标写错当没写处理（不因此掐断出图）", len(c) == 1 and c[0]["x"] is None)

c = nq.parse_characters("1girl | 1.8,-0.5")
check("坐标超范围会被夹到 0~1", c[0]["x"] == 1.0 and c[0]["y"] == 0.0, f"{c[0]['x']},{c[0]['y']}")

check("空文本 → 空列表", nq.parse_characters("") == [] and nq.parse_characters(None) == [])

# ---- 1.5) 角色卡面板写进来的 JSON 格式 ----
c = nq.parse_characters(json.dumps([{"prompt": "1girl, silver hair", "x": 0.3, "y": 0.5},
                                    {"prompt": "1boy, black hair", "x": None, "y": None}]))
check("JSON 格式（角色卡面板存的）能解析",
      len(c) == 2 and c[0]["prompt"] == "1girl, silver hair" and c[0]["x"] == 0.3
      and c[1]["x"] is None, json.dumps(c, ensure_ascii=False))

c = nq.parse_characters(json.dumps([{"prompt": "1girl", "x": 1.8, "y": -0.5}]))
check("JSON 里的坐标也会夹到 0~1", c[0]["x"] == 1.0 and c[0]["y"] == 0.0, f"{c[0]['x']},{c[0]['y']}")

check("JSON 里空提示词的角色会被丢掉",
      nq.parse_characters(json.dumps([{"prompt": ""}, {"prompt": "1girl"}]))[0]["prompt"] == "1girl")

check("坏 JSON 不会崩（当成老格式处理）",
      nq.parse_characters('[{"prompt": 坏掉的') == [])

# ---- 2) 载荷形状 ----
TWO = "1girl, blue hair | 0.3,0.5\n1boy, black hair | 0.7,0.5"
p = run(characters=TWO)["parameters"]
caps = p["v4_prompt"]["caption"]["char_captions"]
check("char_captions 有两条，顺序就是写的顺序",
      [x["char_caption"] for x in caps] == ["1girl, blue hair", "1boy, black hair"],
      json.dumps(caps, ensure_ascii=False))
check("每个角色带自己的中心点",
      caps[0]["centers"] == [{"x": 0.3, "y": 0.5}] and caps[1]["centers"] == [{"x": 0.7, "y": 0.5}],
      json.dumps([x["centers"] for x in caps], ensure_ascii=False))
check("写了坐标 → use_coords 打开（顶层和 v4_prompt 都要）",
      p["use_coords"] is True and p["v4_prompt"]["use_coords"] is True)
check("负面那一侧一一对应（数量必须一样，否则服务端报错）",
      len(p["v4_negative_prompt"]["caption"]["char_captions"]) == 2)
check("基础提示词仍然在 base_caption 里",
      p["v4_prompt"]["caption"]["base_caption"].startswith("2people"))

p = run(characters="1girl\n1boy")["parameters"]
check("都不写坐标 → use_coords 关掉（由官方按顺序安排位置）",
      p["use_coords"] is False and p["v4_prompt"]["use_coords"] is False,
      f"use_coords={p['use_coords']}")
check("不写坐标时仍然给出 centers（官方要求每条都有）",
      all(x["centers"][0] == {"x": 0.5, "y": 0.5}
          for x in p["v4_prompt"]["caption"]["char_captions"]))

p = run()["parameters"]
check("不写角色时 char_captions 保持空（老工作流行为不变）",
      p["v4_prompt"]["caption"]["char_captions"] == []
      and p["v4_negative_prompt"]["caption"]["char_captions"] == []
      and p["use_coords"] is False)

# ---- 3) 数量上限 ----
p = run(characters="\n".join(f"char{i}" for i in range(9)))["parameters"]
check("V4.5 超过 6 个 → 只发前 6 个（官方上限）",
      len(p["v4_prompt"]["caption"]["char_captions"]) == 6,
      f"{len(p['v4_prompt']['caption']['char_captions'])} 个")
p = run(model="V5 完整版", characters="\n".join(f"char{i}" for i in range(9)))["parameters"]
check("V5 上限更宽（9 个全发）",
      len(p["v4_prompt"]["caption"]["char_captions"]) == 9,
      f"{len(p['v4_prompt']['caption']['char_captions'])} 个")
check("V5 官方上限是 22（不是之前写错的 32）", nq.CHAR_LIMIT["V5 完整版"] == 22,
      str(nq.CHAR_LIMIT))
p = run(model="V5 完整版", characters="\n".join(f"char{i}" for i in range(23)))["parameters"]
check("V5 超过 22 个只发前 22 个",
      len(p["v4_prompt"]["caption"]["char_captions"]) == 22,
      f"{len(p['v4_prompt']['caption']['char_captions'])} 个")

# ---- 4) 和精确参考能同时用 ----
nq._load_reference = lambda name: Image.new("RGB", (80, 100), (10, 200, 10))
p = run(reference="ref.png", characters=TWO)["parameters"]
check("角色提示词 + 精确参考可以同时发",
      len(p["v4_prompt"]["caption"]["char_captions"]) == 2
      and p["director_reference_images"] == ["director_reference_0"],
      f"角色 {len(p['v4_prompt']['caption']['char_captions'])} 个，参考图字段 {p.get('director_reference_images')}")

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)
