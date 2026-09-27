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

"""单独测试 NAIQuick 的图生图相关逻辑（不需要 token，不联网）。"""
import sys

# 把 ComfyUI 根目录加进 sys.path（自动探测出来的，不写死路径）
sys.path.insert(0, COMFY_ROOT_S)

# 导入插件时会去挂 HTTP 路由，需要 ComfyUI 的服务器实例；
# 没在跑服务器（比如只想跑测试）就优雅跳过，别报一堆看不懂的错。
try:
    from custom_nodes.nai_size_steps import nai_quick as q  # noqa: E402
except AttributeError as e:
    if "PromptServer" in str(e):
        print("[跳过] 这个测试要 ComfyUI 的服务器实例（PromptServer.instance）。")
        print("       先启动 ComfyUI 再跑，或者干脆跳过它 —— 其余测试不依赖服务器。")
        sys.exit(0)
    raise

print("1) 参考图下拉框选项")
opts = q._input_images()
print("   ", opts[:6], "..." if len(opts) > 6 else "")

print("\n2) 按参考图比例自动挑官方档位（跟随比例开关）")
for w, h in [(832, 1216), (1216, 832), (1024, 1024), (1920, 1080), (1080, 1920), (1500, 1000), (640, 960)]:
    tw, th = q._closest_preset(w, h)
    print(f"    参考图 {w}x{h} (比例 {w/h:.3f}) → {tw}x{th} (比例 {tw/th:.3f})")

print("\n3) 读参考图 + 转 base64")
ref = opts[1] if len(opts) > 1 else None
if ref:
    img = q._load_reference(ref)
    print(f"    {ref} → {img.size} {img.mode}")
    resized = img.resize((832, 1216)) if img.size != (832, 1216) else img
    b64 = q.nai_api.image_to_b64_png(resized)
    print(f"    缩放后 {resized.size} → base64 长度 {len(b64)} 字符")
else:
    print("    （input 目录里没有图片，跳过）")

print("\n4) Anlas 预估（复用官方 anlas.py）")
for label, w, h, st, strength in [
    ("常规竖 832x1216 @28步 随机画", 832, 1216, 28, 1.0),
    ("常规方 1024x1024 @28步 随机画", 1024, 1024, 28, 1.0),
    ("大图竖 1024x1536 @28步 随机画", 1024, 1536, 28, 1.0),
    ("壁纸竖 1088x1920 @28步 随机画", 1088, 1920, 28, 1.0),
    ("常规竖 832x1216 @28步 图生图0.7", 832, 1216, 28, 0.7),
    ("常规竖 832x1216 @40步 随机画", 832, 1216, 40, 1.0),
]:
    e = q.anlas.estimate_cost(w, h, st, 1, strength=strength, opus=False)
    eo = q.anlas.estimate_cost(w, h, st, 1, strength=strength, opus=True)
    print(f"    {label:<34} 非Opus {e['total']:>3}   Opus {eo['total']:>3}"
          f"{'（首张免费）' if eo['opus_free'] else ''}")

print("\n5) 模型参数自动跟随")
for label in q.MODEL_CHOICES:
    mid = q.models_catalog.resolve_model_id(label, "")
    d = q.models_catalog.get_default_params(mid)
    print(f"    {label} → {mid}  steps={d['steps']} CFG={d['scale']} sampler={d['sampler']}")
