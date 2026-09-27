"""快捷词库：全局一份 JSON，所有工作流共用。

文件位置：ComfyUI/user/default/nai_quick_snippets.json
每条：{"name": 外显名, "text": 实际写入提示词的词}
坏文件 / 不存在都当成空词库，不影响出图。

提示词里可以直接写外显名（例如 V5），生成前由 expand() 换成实际词；
想发字面量就写成 "V5"（带引号 = 不展开）。
"""

import json
import os
import re


def _say(*args, **kw):
    """打日志的兜底版本：控制台编码（GBK）编不出的字符替换成 ? 再打，绝不抛异常。

    为什么需要：print 遇到编不出的字符会抛 UnicodeEncodeError，
    而 ComfyUI 打印这个异常时又编不出来 —— 结果是执行线程直接死掉、
    任务永远卡在 0%（2026-09-25 那次日志里的 1024^2 就是这么挂的）。
    宁可日志里出现几个问号，也不能让出图挂掉。
    """
    try:
        print(*args, **kw)
    except UnicodeEncodeError:
        safe = [str(a).encode("gbk", "replace").decode("gbk", "replace") for a in args]
        print(*safe, **kw)
MAX_ITEMS = 500
MAX_TEXT = 2000
MAX_NAME = 60

FILENAME = "nai_quick_snippets.json"


def _path():
    try:
        import folder_paths
        base = folder_paths.get_user_directory()
    except Exception:
        base = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
            os.path.abspath(__file__)))), "user")
    return os.path.join(base, "default", FILENAME)


def clean(items):
    """只留合法条目：名字和词都非空、长度受限、条数受限。"""
    out = []
    if not isinstance(items, list):
        return out
    for it in items:
        if not isinstance(it, dict):
            continue
        name = str(it.get("name", "")).strip()[:MAX_NAME]
        text = str(it.get("text", "")).strip()[:MAX_TEXT]
        if not name or not text:
            continue
        out.append({"name": name, "text": text})
        if len(out) >= MAX_ITEMS:
            break
    return out


def load():
    try:
        with open(_path(), encoding="utf-8") as f:
            return clean(json.load(f))
    except FileNotFoundError:
        return []
    except Exception as exc:
        _say(f"[NAI 快捷出图] 快捷词库读不出来（当成空库）：{exc}", flush=True)
        return []


def save(items):
    """先写临时文件再替换，避免写到一半断电把词库弄坏；旧的那份留成 .bak。"""
    data = clean(items)
    path = _path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    if os.path.exists(path):
        try:
            os.replace(path, path + ".bak")
        except OSError:
            pass
    os.replace(tmp, path)
    return data


# ---------------- 提示词里的别名展开 ----------------

def tidy(text):
    """把实际词规整一下：去掉首尾多余逗号/空白，多余空格压成一个。"""
    t = str(text).strip()
    t = re.sub(r"^[,\s]+", "", t)
    t = re.sub(r"[,\s]+$", "", t)
    t = re.sub(r"\s{2,}", " ", t)
    return t


def expand(text, items):
    """把提示词里的外显名换成实际词。

    规则：
    - 按逗号/换行切段，某段【整段】正好等于外显名才换（"厚涂风格" 这种不会被误伤）
    - 写成 "V5"（首尾带引号）= 字面量，去掉引号原样发出
    - 带权重的写法 (V5:1.2) 不展开（实际词可能含多个标签，加权重会有歧义）
    - 换行和缩进保持原样，只替换命中的那一段

    返回 (展开后的文本, 命中的外显名列表)
    """
    if not text or not items:
        return text, []
    mapping = {}
    for it in items:
        if isinstance(it, dict):
            name = str(it.get("name", "")).strip()
            if name:
                mapping[name] = str(it.get("text", ""))
    if not mapping:
        return text, []

    hits = []

    def repl(match):
        raw = match.group(0)
        stripped = raw.strip()
        if len(stripped) >= 2 and stripped.startswith('"') and stripped.endswith('"'):
            return raw.replace(stripped, stripped[1:-1], 1)
        if stripped in mapping:
            hits.append(stripped)
            return raw.replace(stripped, tidy(mapping[stripped]), 1)
        return raw

    return re.sub(r"[^,\n]+", repl, text), hits

