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

"""验证快捷词库的存储与别名展开 + 精确参考的 Anlas 加价。

词库部分：直接调 snippets 模块（不经过 ComfyUI 服务器）。
加价部分：把 NovelAIClient 换成假的，看 run() 算出来的钱和余额判断。
"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile

from PIL import Image

NODE_DIR = r"E:\mby33\Documents\ComfyUI\ComfyUI\custom_nodes\nai_size_steps"
sys.path.insert(0, r"E:\mby33\Documents\ComfyUI\ComfyUI")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


snip = load("nai_snippets_mod", os.path.join(NODE_DIR, "snippets.py"))
nq = load("nai_quick_mod", os.path.join(NODE_DIR, "nai_quick.py"))

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + extra if extra else ''}")


# ---------------- 1) 快捷词库存储 ----------------
# 词库测试文件放在工作区里（系统临时目录被沙箱挡着写不了）
_TMPDIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_snippets_test")
os.makedirs(_TMPDIR, exist_ok=True)
tmp = os.path.join(_TMPDIR, "nai_quick_snippets.json")
for _f in (tmp, tmp + ".bak", tmp + ".tmp"):
    if os.path.exists(_f):
        os.remove(_f)
snip._path = lambda: tmp

check("文件还不存在时读成空词库", snip.load() == [])

saved = snip.save([{"name": "厚涂", "text": "0.75::artist:cogecha::"},
                   {"name": "校服", "text": "school uniform"}])
check("写进去再读出来内容一致", snip.load() == saved and len(snip.load()) == 2,
      json.dumps(snip.load(), ensure_ascii=False))

snip.save([{"name": "第三条", "text": "x"}])
check("再次保存会留一份 .bak（防手滑）", os.path.exists(tmp + ".bak"))

snip.save([{"name": "  ", "text": "只有词"}])
check("名字空的条目会被丢掉", snip.load() == [], json.dumps(snip.load(), ensure_ascii=False))

snip.save([{"name": "名字", "text": "   "}])
check("词空的条目会被丢掉", snip.load() == [])

snip.save([{"name": "n", "text": "t", "多余字段": 1}, "不是字典", 42])
check("非法条目被跳过、合法条目保留",
      snip.load() == [{"name": "n", "text": "t"}], json.dumps(snip.load(), ensure_ascii=False))

snip.save([{"name": "长" * 200, "text": "词" * 5000}])
it = snip.load()[0]
check("超长的名字和词会被截断", len(it["name"]) == 60 and len(it["text"]) == 2000,
      f'{len(it["name"])}/{len(it["text"])}')

with open(tmp, "w", encoding="utf-8") as f:
    f.write("{坏掉的 JSON")
check("词库文件坏了也不会崩，当空库处理", snip.load() == [])

# ---------------- 1.5) 别名展开（提示词里写外显名，发出去是实际词） ----------------
REAL_V5 = (",0.75::artist:ningen mame::, 0.75::artist:chen bin::, 0.75::artist:wlop::, "
           "0.75::artist:cogecha::, 0.75::artist:ogipote::, 0.75::artist:ciloranko::, "
           "0.75::artist:miyase mahiro::,year 2023,1.5::Low brightness,underexposure::, "
           " -2::pale colors,::-2::overexposure,::,  ")
ALIASES = [{"name": "V5", "text": REAL_V5}, {"name": "厚涂", "text": "thick painting"}]

out, hits = snip.expand("1girl, V5, solo, standing", ALIASES)
check("他的例子：V5 → 那一整串实际词（逗号/空格都规整过）",
      out.startswith("1girl, 0.75::artist:ningen mame::") and out.endswith("::, solo, standing")
      and ",," not in out and "  " not in out and hits == ["V5"],
      out[:80] + " …")

check("实际词开头的逗号和结尾的逗号都被去掉",
      snip.expand("V5", ALIASES)[0].startswith("0.75::") and snip.expand("V5", ALIASES)[0].endswith("::"))

out, hits = snip.expand('1girl, "V5", solo', ALIASES)
check("带引号的 \"V5\" = 字面量，不展开（引号去掉）", out == "1girl, V5, solo" and hits == [],
      out)

out, hits = snip.expand("1girl, (V5:1.2), solo", ALIASES)
check("带权重的 (V5:1.2) 不展开（实际词可能含多个标签，加权重有歧义）",
      out == "1girl, (V5:1.2), solo" and hits == [], out)

check("含别名的普通词不会被误伤（V5风格 不是整段相等）",
      snip.expand("V5风格, solo", ALIASES)[0] == "V5风格, solo")

check("一段里多个别名都展开、顺序不变",
      snip.expand("厚涂, V5", ALIASES)[1] == ["厚涂", "V5"])

check("换行和缩进保持原样（只换命中的那一段）",
      snip.expand("1girl,\nV5,\nsolo", ALIASES)[0].startswith("1girl,\n0.75::artist:"))

check("空词库 / 坏词库时原样返回，不报错",
      snip.expand("1girl, V5", []) == ("1girl, V5", [])
      and snip.expand("1girl, V5", None) == ("1girl, V5", []))

# ---------------- 2) 精确参考的 Anlas 加价 ----------------
def fake_png(size=(48, 64)):
    buf = io.BytesIO()
    Image.new("RGB", size, (9, 9, 9)).save(buf, "PNG")
    return buf.getvalue()


CAPTURED = {}


class FakeClient:
    balance = 9999

    def __init__(self, token, proxy=None, **kw):
        pass

    def subscription(self):
        return {"tier_name": "Opus", "active": True, "opus": True,
                "anlas": FakeClient.balance, "anlas_unlimited": False}

    def generate(self, payload, attachments=None):
        CAPTURED["payload"] = payload
        return [fake_png()]


nq.nai_api.NovelAIClient = FakeClient
nq._load_reference = lambda name: Image.new("RGB", (80, 100), (5, 5, 5))

NODE = nq.NAIQuick()
BASE = dict(token="pst-test", proxy="", model="V4.5 完整版", positive="1girl",
            negative="", size_tier="常规图", size_direction="竖图",
            follow_reference=False, steps=28, reference=nq.NO_REFERENCE,
            ref_strength=1.0, seed=12345, ref_type="角色", ref_fidelity=1.0, characters="")

import contextlib

LOG = io.StringIO()


def run(**over):
    LOG.truncate(0)
    LOG.seek(0)
    with contextlib.redirect_stdout(LOG):
        try:
            nq.NAIQuick.run(NODE, **{**BASE, **over})
            return LOG.getvalue(), None
        except ValueError as e:
            return LOG.getvalue(), str(e)


out, err = run()
check("不带参考图：常规图 28 步在 Opus 下依然免费（0 加价）",
      err is None and "Opus 0 Anlas" in out, [l for l in out.splitlines() if "预计消耗" in l][0])

out, err = run(reference="ref.png")
line = [l for l in out.splitlines() if "预计消耗" in l][0]
check("带 1 张参考图：加 5 Anlas，并且不再显示「首张免费」",
      "非Opus 25 Anlas" in line and "Opus 5 Anlas" in line and "首张免费" not in line, line)
check("日志里写明了加价明细", "含精确参考 1 张 +5" in line, line)

# 余额刚好差一点：必须被拦下来（以前少算 5 会放过去）
FakeClient.balance = 20
out, err = run(reference="ref.png", size_tier="大图", size_direction="横图")
check("余额 20、实际要 30+5=35 → 拦下来不扣费",
      err is not None and "余额不足" in err and "35" in err, str(err))
FakeClient.balance = 36
out, err = run(reference="ref.png", size_tier="大图", size_direction="横图")
check("余额 36（刚好够 35）→ 放行", err is None, str(err))

# ---------------- 3) 走完整 run()：确认发出去的是展开后的词 ----------------
snip.save(ALIASES)
nq.snippets = snip                     # 节点里用的就是这个模块
LOG2 = io.StringIO()
with contextlib.redirect_stdout(LOG2):
    nq.NAIQuick.run(NODE, **{**BASE, "positive": "1girl, V5, standing",
                             "negative": "low quality, 厚涂"})
sent = CAPTURED["payload"]["parameters"]["v4_prompt"]["caption"]["base_caption"]
sent_neg = CAPTURED["payload"]["parameters"]["negative_prompt"]
check("真发出去的正面提示词里已经是实际词（框里只写了 V5）",
      "0.75::artist:ningen mame::" in sent and "V5" not in sent, sent[:70] + " …")
check("负面提示词里的别名也展开了",
      "thick painting" in sent_neg and "厚涂" not in sent_neg, sent_neg[:60])
check("日志里打印了展开对照",
      "别名展开" in LOG2.getvalue() and "V5" in LOG2.getvalue(),
      " / ".join([l for l in LOG2.getvalue().splitlines() if "别名" in l][:1]))

print("\n全部通过" if fails == 0 else f"\n{fails} 项失败")
sys.exit(0 if fails == 0 else 1)
