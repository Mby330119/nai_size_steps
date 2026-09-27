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

"""验证 nai_api 的连接中断重试与端点切换。

覆盖：中断两次后成功 / 一直中断会重试到上限 / 401 不重试 / 429 照旧重试 /
主端点连不上自动换备用端点 / 查余额也能换端点。
"""
import importlib.util
import io
import json
import sys
import zipfile

from PIL import Image

PATH = r"E:\mby33\Documents\ComfyUI\ComfyUI\custom_nodes\ComfyUI-NovelAI-Cloud\nai_api.py"
spec = importlib.util.spec_from_file_location("nai_api_core", PATH)
mod = importlib.util.module_from_spec(spec)
sys.modules["nai_api_core"] = mod
spec.loader.exec_module(mod)

# 造一个合法响应：ZIP 内含 DEFLATE 压缩的 PNG
png = io.BytesIO()
Image.new("RGB", (8, 8), (255, 0, 0)).save(png, "PNG")
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("image_0.png", png.getvalue())
ZIP_BYTES = buf.getvalue()

NET_ERR = ("网络错误: [WinError 10054] 远程主机强迫关闭了一个现有的连接。"
           "\n—— 经代理 http://127.0.0.1:7897 的连接被中途断开（代理本身通常是好的，多为线路抖动）")

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + extra if extra else ''}")


def run(script, label):
    """script: 每次请求返回什么。返回 (结果或异常, 请求次数)"""
    calls = []

    def fake_http(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
        calls.append(url)
        action = script(len(calls))
        if action == "net":
            raise mod.NAIError(NET_ERR, status=0)
        if action == "401":
            return 401, b'{"message":"unauthorized"}', "application/json"
        return 200, ZIP_BYTES, "application/zip"

    mod._http = fake_http
    client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
    try:
        out = client.generate({"prompt": "x"})
        return out, len(calls)
    except mod.NAIError as e:
        return e, len(calls)


out, n = run(lambda i: "net" if i <= 2 else "ok", "中断两次后成功")
check("中断两次后第 3 次成功", isinstance(out, list) and len(out) == 1 and n == 3, f"请求 {n} 次")

out, n = run(lambda i: "net", "一直中断")
expect = mod._NET_TRIES * len(mod.GENERATE_HOSTS)
check(f"两个端点都连不上 → 各试 {mod._NET_TRIES} 次（共 {expect} 次）后报错",
      isinstance(out, mod.NAIError) and n == expect,
      f"请求 {n} 次（{len(mod.GENERATE_HOSTS)} 个端点 × {mod._NET_TRIES} 次）")
check("最终错误里带可操作提示", "线路抖动" in str(out), str(out)[:60].replace("\n", " "))

out, n = run(lambda i: "401", "401")
check("401 不重试（立刻报错，不浪费次数）", isinstance(out, mod.NAIError) and n == 1, f"请求 {n} 次")

# 429 的原有重试不能被破坏
calls = []


def fake_429(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    calls.append(url)
    if len(calls) == 1:
        return 429, b'{"message":"concurrency limit"}', "application/json"
    return 200, ZIP_BYTES, "application/zip"


mod._http = fake_429
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
pngs = client.generate({"prompt": "x"})
check("429 并发锁仍然会重试并成功", len(pngs) == 1 and len(calls) == 2, f"请求 {len(calls)} 次")

# ---- 主端点抖动时：在同一端点上重试（2026-09-23 起不再换备用端点）----
# 为什么不再换：api.novelai.net 已被官方停用 —— 出图返回 404「deprecation」，
# V4.5/V5 的模型名返回 400「model must be a valid enum value」。
# 换过去只会把"代理抖了一下"变成一句看不懂的报错（用户实际踩过）。
hosts = []


def fake_flaky(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    hosts.append(url.split("/ai/")[0])
    if len(hosts) <= 2:
        raise mod.NAIError("网络错误: [SSL: UNEXPECTED_EOF_WHILE_READING] EOF occurred in violation "
                           "of protocol\n—— 经代理的连接被中途断开", status=0)
    return 200, ZIP_BYTES, "application/zip"


mod._http = fake_flaky
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
pngs = client.generate({"prompt": "x"})
check("主端点抖动两次后在第 3 次成功（同端点重试，不再跳槽）",
      len(pngs) == 1 and len(hosts) == 3, f"请求 {len(hosts)} 次")
check("全程只打主端点 image.novelai.net（废弃的备用端点一次都不碰）",
      set(hosts) == {"https://image.novelai.net"},
      "请求过的端点: " + " → ".join(h.replace("https://", "") for h in hosts))
check("端点列表里已经去掉 api.novelai.net", mod.GENERATE_HOSTS == (mod.IMAGE_HOST,),
      str(mod.GENERATE_HOSTS))

# 服务器真回了那句"废弃端点才会有的报错"时，要给说人话的提示
def fake_enum(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    return 400, b'{"statusCode":400,"message":"model must be a valid enum value"}', "application/json"


mod._http = fake_enum
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
try:
    client.generate({"prompt": "x"})
    check("model enum 报错应抛出异常", False)
except mod.NAIError as e:
    check("遇到 model must be a valid enum value 时给中文可操作提示",
          "模型名不被服务器接受" in str(e) and "代理" in str(e), str(e)[:80])


def fake_deprecated(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    return 404, (b'{"statusCode":404,"message":"On 2024-02-21, we announced the deprecation of '
                 b'api.novelai.net for image generation."}'), "application/json"


mod._http = fake_deprecated
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
try:
    client.generate({"prompt": "x"})
    check("废弃端点 404 应抛出异常", False)
except mod.NAIError as e:
    check("遇到「已停用」的 404 时也翻译成中文提示",
          "已停用这个接口地址" in str(e), str(e)[:80])

# 令牌失效这类问题不该瞎重试
hosts.clear()


def fake_401(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    hosts.append(url.split("/ai/")[0])
    return 401, b'{"message":"unauthorized"}', "application/json"


mod._http = fake_401
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
try:
    client.generate({"prompt": "x"})
    check("401 直接报错", False)
except mod.NAIError as e:
    check("401 直接报错、不浪费重试次数", len(hosts) == 1 and e.status == 401,
          f"只请求了 {len(hosts)} 次")

# 查余额同样是"同端点重试"，不再换端点
seen = []


def fake_sub(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    seen.append(url.split("/user/")[0])
    if len(seen) <= 2:
        raise mod.NAIError("网络错误: TLS 握手被重置", status=0)
    return 200, json.dumps({"tier": 3, "active": True,
                            "trainingStepsLeft": {"fixedTrainingStepsLeft": -2}}).encode(), "application/json"


mod._http = fake_sub
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
info = client.subscription()
check("查余额抖动后也能自己重试成功（同端点），不会误报连不上",
      info["opus"] is True and len(seen) == 3 and set(seen) == {"https://image.novelai.net"},
      "请求顺序: " + " → ".join(h.replace("https://", "") for h in seen))

# ---- Anlas 余额解析（真实踩过的坑：只读"本月赠送"那一项，结果面板显示 0）----
REAL = {   # 2026-09-23 从他账号抓到的真实响应（本月赠送已用完，但还有已购的 1863）
    "tier": 3, "active": True, "paymentProcessor": "chargebee", "expiresAt": 1792244246,
    "perks": {"maxPriorityActions": 1000, "startPriority": 10, "contextTokens": 8192,
              "unlimitedMaxPriority": True, "moduleTrainingSteps": 10000},
    "trainingStepsLeft": {"fixedTrainingStepsLeft": 0, "purchasedTrainingSteps": 1863},
    "accountType": 0, "isGracePeriod": False, "isPaypal": False,
    "usage": {"percent": 70, "isNegative": False, "timeUntilNextPercent": 7888},
}
r = mod.parse_subscription(REAL)
check("真实响应：余额 = 本月赠送 0 + 已购 1863 = 1863（不再显示 0）",
      r["anlas"] == 1863, f"anlas={r['anlas']} fixed={r['anlas_fixed']} purchased={r['anlas_purchased']}")
check("真实响应：档位 Opus、订阅有效", r["opus"] is True and r["tier_name"] == "Opus")
check("两项都单独报出来，面板能显示明细",
      r["anlas_fixed"] == 0 and r["anlas_purchased"] == 1863)

r = mod.parse_subscription({"tier": 2, "active": True,
                            "trainingStepsLeft": {"fixedTrainingStepsLeft": 2055,
                                                  "purchasedTrainingSteps": 0}})
check("只有本月赠送时按它算（2055）", r["anlas"] == 2055, f"anlas={r['anlas']}")

r = mod.parse_subscription({"tier": 3, "active": True,
                            "trainingStepsLeft": {"fixedTrainingStepsLeft": -2}})
check("负数哨兵仍是「无限档」（不显示成 -2）",
      r["anlas"] is None and r["anlas_unlimited"] is True, str(r["anlas"]))

r = mod.parse_subscription({"tier": 0, "active": False})
check("响应里没有余额字段时报「未知」而不是 0",
      r["anlas"] is None and r["opus"] is False, str(r["anlas"]))

# 附件（精确参考的参考图）必须原样传到 HTTP 层，不能被重试逻辑吃掉
sent = []


def fake_files(url, token=None, body=None, proxy=None, timeout=120, method=None, attachments=None):
    sent.append(attachments)
    return 200, ZIP_BYTES, "application/zip"


mod._http = fake_files
client = mod.NovelAIClient("pst-test", proxy="http://127.0.0.1:7897")
client.generate({"prompt": "x"}, attachments={"director_reference_0": b"PNGDATA"})
check("附件（参考图）原样传到 HTTP 层",
      sent == [{"director_reference_0": b"PNGDATA"}], str(sent))

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)
