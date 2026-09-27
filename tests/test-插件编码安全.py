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
r"""插件日志的编码安全自测。

背景（2026-09-25 真实事故）：日志里有个 '²'，他那台机器的控制台是 GBK，
print 抛 UnicodeEncodeError；ComfyUI 打印这个异常时又编不出来 ——
执行线程直接死掉，任务永远停在 0%。

这个测试盯三件事：
  ① 所有插件的字符串常量都不许含 GBK 编不出来的字符
  ② 所有 print 都必须走 _say()（有兜底），文件里不许再有裸 print
  ③ _say() 真的扛得住：控制台编不出时替换成 ?，不抛异常

用法：ComfyUI\python_embeded\python.exe test-插件编码安全.py
"""
import ast
import importlib.util
import io
import pathlib
import sys

COMFY = pathlib.Path(r"E:\mby33\Documents\ComfyUI\ComfyUI")
PLUGINS = COMFY / "custom_nodes"
DIRS = ["nai_size_steps", "anima_quick", "ComfyUI-NovelAI-Cloud", "anima_size_selector"]

fails = 0


def check(name, ok, extra=""):
    global fails
    if not ok:
        fails += 1
    print(f"{'[OK]' if ok else '[XX]'} {name}{'  ' + str(extra) if extra else ''}")


def py_files():
    # 跳过测试自己的目录：这些测试文件里**故意**写着 '²' 之类的怪字符（用来验证 _say() 兜底），
    # 扫进来必然误报。要测的是插件源码，不是测试代码。
    skip = TESTS_DIR
    for d in DIRS:
        root = PLUGINS / d
        if not root.is_dir():
            continue
        for f in sorted(root.rglob("*.py")):
            if "__pycache__" in str(f):
                continue
            if skip in f.parents:
                continue
            yield f


def bad_chars(s):
    out = []
    for ch in s:
        try:
            ch.encode("gbk")
        except UnicodeEncodeError:
            out.append(ch)
    return out


print("=== 1. 字符串常量里不许有 GBK 编不出来的字符 ===")
bad_total = 0
for f in py_files():
    src = f.read_text(encoding="utf-8")
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        check(f"{f.name} 能解析", False, str(e))
        continue
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            bad = bad_chars(node.value)
            if bad:
                bad_total += 1
                check(f"{f.relative_to(PLUGINS)}:{node.lineno} 没有怪字符", False,
                      f"{''.join(sorted(set(bad)))!r} ← {node.value.strip()[:50]}")
check("全部插件的字符串常量都干净", bad_total == 0, f"{bad_total} 处有问题")

print("\n=== 2. 不许有裸 print（都得走 _say）===")
bare_total = 0
say_missing = 0
for f in py_files():
    src = f.read_text(encoding="utf-8")
    tree = ast.parse(src)
    # _say() 自己身体里那两个 print 是兜底实现本身，当然留着
    say_ranges = [(n.lineno, n.end_lineno) for n in tree.body
                  if isinstance(n, ast.FunctionDef) and n.name == "_say"]
    bare = [n.lineno for n in ast.walk(tree)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            and n.func.id == "print"
            and not any(lo <= n.lineno <= hi for lo, hi in say_ranges)]
    if bare:
        bare_total += len(bare)
        check(f"{f.relative_to(PLUGINS)} 没有裸 print", False, f"第 {bare[:5]} 行")
    if ("_say(" in src) and not say_ranges:
        say_missing += 1
        check(f"{f.relative_to(PLUGINS)} 用了 _say 就得有定义", False)
check("除了 _say 自己，没有裸 print 了", bare_total == 0, f"{bare_total} 处")
check("凡是用到 _say 的文件都定义了它", say_missing == 0)
check("确实铺开了（12 个文件都装了 _say）",
      sum(1 for f in py_files() if "def _say(" in f.read_text(encoding="utf-8")) >= 11,
      f"{sum(1 for f in py_files() if 'def _say(' in f.read_text(encoding='utf-8'))} 个文件")

print("\n=== 3. _say() 真的扛得住编不出的字符 ===")


class GBKConsole:
    """假装是那台机器上的控制台：编不出就抛，跟真的一样。"""

    def __init__(self):
        self.parts = []

    def write(self, s):
        s.encode("gbk")            # 编不出 → UnicodeEncodeError
        self.parts.append(s)

    def flush(self):
        pass

    @property
    def text(self):
        return "".join(self.parts)


spec = importlib.util.spec_from_file_location(
    "nq_enc_test", PLUGINS / "nai_size_steps" / "nai_quick.py")
nq = importlib.util.module_from_spec(spec)
sys.modules["nq_enc_test"] = nq
spec.loader.exec_module(nq)

real_stdout = sys.stdout
try:
    fake = GBKConsole()
    sys.stdout = fake
    try:
        nq._say("面积 1024x1024、步数 28，Opus 免费")      # 正常内容
        nq._say("面积 ≤1024^2、步数 ≤28")                  # 曾经炸过的写法（现在是 ^2）
        nq._say("怪字符测试：\u00b2 \u2264 \u4e2d\u6587")   # 故意塞编不出的
        ok = True
        err = ""
    except Exception as e:                                  # noqa: BLE001
        ok = False
        err = f"{type(e).__name__}: {e}"
    finally:
        sys.stdout = real_stdout
    check("_say 遇到 GBK 编不出的字符也不抛异常", ok, err)
    check("编不出的字符被替换成 ?（不是整条日志丢掉）",
          "?" in fake.text and "中文" in fake.text, repr(fake.text[:120]))
    check("正常内容原样打出来", "Opus 免费" in fake.text)
finally:
    sys.stdout = real_stdout

print("\n=== 4. 真 print 会炸（证明这个兜底不是白加的）===")


class Boom:
    def __init__(self):
        self.raisd = False

    def write(self, s):
        s.encode("gbk")
        raise AssertionError("不该走到这里")

    def flush(self):
        pass


probe = io.StringIO()
try:
    sys.stdout = Boom()
    try:
        print("面积 ≤1024²")           # 裸 print + 怪字符
        raised = False
    except UnicodeEncodeError:
        raised = True
finally:
    sys.stdout = real_stdout
check("裸 print 遇到 '²' 确实会抛（这就是当时挂掉的原因）", raised)

print(f"\n{'全部通过' if not fails else str(fails) + ' 项失败'}")
sys.exit(1 if fails else 0)
