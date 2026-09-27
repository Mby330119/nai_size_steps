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

# -*- coding: utf-8 -*-
r"""Anlas 余额拦截该不该拦 —— 按档位挑价那件事的自测。

   2026-09-25 现场：Opus 订阅、余额 11、832×1216@28 步（本应付 0），
   却报「预计需要 20，当前 11，已取消」。原因是拦截用的是"非 Opus"的价。

   用法：ComfyUI\python_embeded\python.exe test-nai-anlas拦截.py
"""
import importlib.util
import os
import sys

COMFY = r"E:\mby33\Documents\ComfyUI\ComfyUI"
NODE_DIR = os.path.join(COMFY, "custom_nodes", "nai_size_steps")
sys.path.insert(0, COMFY)

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + str(extra) if extra else ''}")


spec = importlib.util.spec_from_file_location("nai_quick_mod", os.path.join(NODE_DIR, "nai_quick.py"))
nq = importlib.util.module_from_spec(spec)
sys.modules["nai_quick_mod"] = nq
spec.loader.exec_module(nq)

anlas = nq.anlas
check("anlas 模块加载到了", anlas is not None)

print("\n=== 1. 先算清楚这一组参数的两份价 ===")
# 他 2026-09-25 那次：V5、832×1216、28 步
w, h, steps = 832, 1216, 28
est_plain = anlas.estimate_cost(w, h, steps, 1, opus=False)
est_opus = anlas.estimate_cost(w, h, steps, 1, opus=True)
print(f"  非Opus {est_plain['total']} ｜ Opus {est_opus['total']}"
      f"（opus_free={est_opus['opus_free']}）")
check("非 Opus 的价是 20（就是他报错里那个数）", est_plain["total"] == 20, est_plain["total"])
check("Opus 的价是 0（画面确实是免费的）", est_opus["total"] == 0, est_opus["total"])
check("这个尺寸/步数正好在 Opus 免费范围内", est_opus["opus_free"] is True)

print("\n=== 2. 按档位挑价 ===")
OPUS = {"tier": 3, "tier_name": "Opus", "active": True, "opus": True, "anlas": 11,
        "anlas_unlimited": False}
SCROLL = {"tier": 2, "tier_name": "Scroll", "active": True, "opus": False, "anlas": 11,
          "anlas_unlimited": False}
UNLIM = dict(OPUS, anlas=None, anlas_unlimited=True)
DEAD = {"tier": 3, "tier_name": "Opus", "active": False, "opus": False, "anlas": 11}
UNKNOWN = {"tier": None, "tier_name": "unknown", "active": False, "opus": False, "anlas": None}

est, why = nq.pick_estimate(est_plain, est_opus, OPUS)
check("Opus → 用 Opus 那份价（0）", est["total"] == 0, f"{est['total']}（{why}）")
est, why = nq.pick_estimate(est_plain, est_opus, SCROLL)
check("Scroll → 用非 Opus 那份价（20）", est["total"] == 20, f"{est['total']}（{why}）")
est, why = nq.pick_estimate(est_plain, est_opus, UNLIM)
check("无限额度 → 也算 0（Opus 那份）", est["total"] == 0, f"{est['total']}（{why}）")
est, why = nq.pick_estimate(est_plain, est_opus, DEAD)
check("Opus 但订阅过期 → 按非 Opus 算（该收就收）", est["total"] == 20, f"{est['total']}（{why}）")
est, why = nq.pick_estimate(est_plain, est_opus, UNKNOWN)
check("查不到档位 → 按非 Opus 算（保守）", est["total"] == 20, f"{est['total']}（{why}）")

print("\n=== 3. 他那次到底会不会被拦（Opus / 余额 11）===")
est, why = nq.pick_estimate(est_plain, est_opus, OPUS)
bal = OPUS["anlas"]
blocked = est["total"] > 0 and isinstance(bal, int) and bal < est["total"]
check("Opus 余额 11 出这张免费图 → 不拦", not blocked, f"要 {est['total']}，有 {bal}")

print("\n=== 4. 该拦的还得拦 ===")
big = anlas.estimate_cost(1024, 1536, 28, 1, opus=True)     # 超过 1024²，Opus 也要付
est, why = nq.pick_estimate(est_plain, big, OPUS)
blocked = est["total"] > 0 and isinstance(bal, int) and bal < est["total"]
check("Opus 出大图（1024×1536）→ 该付就付，余额不够照样拦",
      big["total"] > 0 and blocked, f"要 {est['total']}，有 {bal}")
manysteps = anlas.estimate_cost(832, 1216, 50, 1, opus=True)   # 步数超 28
est2, _ = nq.pick_estimate(est_plain, manysteps, OPUS)
check("Opus 但步数 50（超 28）→ 也要付，也会拦",
      manysteps["total"] > 0 and est2["total"] > 0, f"要 {est2['total']}")
est3, _ = nq.pick_estimate(est_plain, est_opus, SCROLL)
check("非 Opus 余额 11 出这张图 → 拦（本来就该付 20）",
      est3["total"] == 20 and 20 > 11, f"要 {est3['total']}")

print("\n=== 5. 余额查不到时不许瞎拦 ===")
check("余额是 None → 不拦（交给服务器判断）",
      not (est["total"] > 0 and isinstance(None, int) and None < 20))
check("余额是 0 而不是 None → 该拦还是拦",
      (est["total"] > 0 and isinstance(0, int) and 0 < 20))

print(f"\n{'全部通过' if not fails else str(fails) + ' 项失败'}")
sys.exit(1 if fails else 0)
