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

"""比对前端 JS 与后端 Python 的“参考图比例 → 官方尺寸档”映射是否完全一致。

两边都改成按档位（常规/大图）分别挑，所以要按档位各测一遍：
同一张 2:3 竖图，选「常规图」应该给 832x1216，选「大图」才给 1024x1536。
"""
import sys

NODE_DIR = r"E:\mby33\Documents\ComfyUI\ComfyUI\custom_nodes\nai_size_steps"
sys.path.insert(0, NODE_DIR)
import nai_quick  # noqa: E402

CASES = [(768, 768), (1920, 1080), (1080, 1920), (1500, 1000), (640, 960),
         (1200, 800), (900, 1600), (2048, 2048), (500, 500), (1024, 768)]

for tier in ("常规", "大图"):
    for w, h in CASES:
        pw, ph = nai_quick._closest_preset(w, h, tier)
        print(f"{tier} {w}x{h} -> {pw}x{ph}")
