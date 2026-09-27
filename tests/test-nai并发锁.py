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
r"""并发锁（429 Concurrent generation is locked）的重试策略自测。

   2026-09-27 现场：服务器说"上一次生成还没结束"，而插件一共只等 15 秒就放弃，
   于是紧接着的点击全部失败。现在锁的等待单独给预算（_LOCK_WAIT 秒，5 秒一探），
   而且不占用别的错误的尝试次数。

   为了跑得快：把 time.sleep / time.time 和 _http_retry_net 都打桩，用假时钟推进。

用法：ComfyUI\python_embeded\python.exe test-nai并发锁.py
"""
import importlib.util
import sys
import time as real_time
from pathlib import Path

COMFY = Path(r"E:\mby33\Documents\ComfyUI\ComfyUI")
sys.path.insert(0, str(COMFY))
spec = importlib.util.spec_from_file_location(
    "nai_api_lock", COMFY / "custom_nodes" / "ComfyUI-NovelAI-Cloud" / "nai_api.py")
nai_api = importlib.util.module_from_spec(spec)
sys.modules["nai_api_lock"] = nai_api
spec.loader.exec_module(nai_api)

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + str(extra) if extra else ''}")


class Clock:
    """假时钟：sleep 只是把时间往前推，不真等。"""

    def __init__(self):
        self.t = 1000.0
        self.slept = []

    def time(self):
        return self.t

    def sleep(self, s):
        self.slept.append(round(s, 1))
        self.t += s


def run_case(responses, attempts=5):
    """responses: 每次请求返回什么（(status, body) 或 ('ok',)）。
       返回 (异常或 None, 请求次数, 累计等待秒数, 是否走到 200)"""
    clock = Clock()
    calls = {"n": 0, "ok": False}
    seq = list(responses)

    def fake_http(url, token=None, body=None, proxy=None, timeout=120, attachments=None):
        calls["n"] += 1
        item = seq[min(calls["n"] - 1, len(seq) - 1)]
        if item[0] == "ok":
            calls["ok"] = True
            # 真 ZIP 数据造不出来，塞一个假的：只要 unzip 抛"没有 PNG"就说明走到 200 了
            return 200, b"not-a-zip", "application/zip"
        return item[0], item[1].encode("utf-8"), "application/json"

    saved_time, saved_sleep = nai_api.time.time, nai_api.time.sleep
    saved_http = nai_api._http_retry_net
    nai_api.time.time = clock.time
    nai_api.time.sleep = clock.sleep
    nai_api._http_retry_net = fake_http
    try:
        client = nai_api.NovelAIClient("pst-x", None, attempts=attempts)
        client.timeout = 1
        err = None
        try:
            client.generate({"x": 1})
        except nai_api.NAIError as e:
            # "响应中没有 PNG 数据" 说明 200 已经到了、锁等到了 —— 算成功
            if "PNG" not in str(e):
                err = e
        except Exception as e:                     # noqa: BLE001
            err = e
        return err, calls["n"], sum(clock.slept), calls["ok"]
    finally:
        nai_api.time.time, nai_api.time.sleep = saved_time, saved_sleep
        nai_api._http_retry_net = saved_http


LOCK = '{"statusCode":429,"message":"Concurrent generation is locked"}'

print("=== 1. 锁了 40 秒后放开 → 应该一直等到成功，而不是 15 秒就放弃 ===")
responses = [(429, LOCK)] * 8 + [("ok",)]
err, calls, waited, reached = run_case(responses)
check("最终没有报错（等到锁放开、出图成功）", err is None and reached, str(err))
check("确实等了 40 秒左右（以前 15 秒就放弃了）", 35 <= waited <= 45, f"等了 {waited} 秒")
check("每 5 秒探一次", calls == 9, f"请求 {calls} 次")

print("\n=== 2. 锁一直不放 → 等满预算后给出人话，而不是甩一串 JSON ===")
err, calls, waited, reached = run_case([(429, LOCK)])
check("等满了 _LOCK_WAIT 秒", waited >= nai_api._LOCK_WAIT, f"等了 {waited} 秒"
      f"（预算 {nai_api._LOCK_WAIT}）")
check("报错是人话（说清是上一次没结束 + 怎么办）",
      err is not None and "上一次生成" in str(err) and "重新点一次" in str(err),
      str(err)[:90] if err else "没有报错")
check("没有无限等下去", calls <= int(nai_api._LOCK_WAIT / nai_api._LOCK_STEP) + 2,
      f"请求 {calls} 次")

print("\n=== 3. 锁的等待不占用别的错误的尝试次数 ===")
# 先锁 3 次（15 秒），再连续 500（本该最多 attempts=5 次）
responses = [(429, LOCK)] * 3 + [(500, "boom")] * 10
err, calls, waited, reached = run_case(responses, attempts=5)
check("500 立刻放弃（它不该重试）", err is not None and "500" in str(err), str(err)[:70])
check("锁的 15 秒照样等满了", waited >= 14, f"等了 {waited} 秒")
check("总请求数 = 锁 3 次 + 500 一次", calls == 4, f"请求 {calls} 次")

print("\n=== 4. 其它 429（不是并发锁）也不该一上来就死 ===")
# 10 次普通 429（50 秒）之后成功：应该等下来，而不是像以前那样几次就放弃
err, calls, waited, reached = run_case([(429, '{"message":"rate limited"}')] * 10 + [("ok",)])
check("普通 429 也走等待逻辑并最终成功", err is None and reached, str(err))
check("等待不超过预算", waited <= nai_api._LOCK_WAIT + nai_api._LOCK_STEP, f"等了 {waited} 秒")

print("\n=== 5. 402 / 401 这些不该等，直接报出来 ===")
err, calls, waited, reached = run_case([(402, "no anlas")])
check("402 立刻失败、不等待", err is not None and waited == 0, f"等了 {waited} 秒")
check("402 的提示照旧（叫你去用免费档/充值）", "Anlas" in str(err), str(err)[:60])
err, calls, waited, reached = run_case([(401, "bad token")])
check("401 立刻失败、不等待", err is not None and waited == 0)

print(f"\n{'全部通过' if not fails else str(fails) + ' 项失败'}")
sys.exit(1 if fails else 0)
