"""NAI 快捷出图（精简版）节点。"""

from aiohttp import web
from server import PromptServer

from . import snippets
from .nai_quick import NAIQuick
from .nai_save import NAISaveImage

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

NODE_CLASS_MAPPINGS = {"NAIQuick": NAIQuick, "NAISaveImage": NAISaveImage}
NODE_DISPLAY_NAME_MAPPINGS = {
    "NAIQuick": "NAI 快捷出图（精简版）",
    "NAISaveImage": "保存图片（NAI，不带令牌）",
}

# 前端面板（实时 Anlas 预估 + 测试连接按钮）
WEB_DIRECTORY = "./web"


@PromptServer.instance.routes.post("/nai_quick/loaded")
async def nai_quick_loaded(request):
    """前端脚本加载成功时回执一次。

    只在控制台留一行，用来判断浏览器那边到底有没有跑到新版脚本：
    日志里有这一行 = 前端脚本生效了；没有 = 页面还是旧的（需要真正刷新）。
    """
    try:
        data = await request.json()
    except Exception:
        data = {}
    _say(f"[NAI 快捷出图] 前端脚本已加载（版本 {data.get('version', '未知')}）", flush=True)
    return web.json_response({"ok": True})


@PromptServer.instance.routes.get("/nai_quick/snippets")
async def nai_quick_snippets_get(request):
    """读取全局快捷词库。"""
    return web.json_response({"ok": True, "items": snippets.load()})


@PromptServer.instance.routes.post("/nai_quick/snippets")
async def nai_quick_snippets_post(request):
    """整份写回快捷词库（前端每次增删都发全量）。"""
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "请求不是合法 JSON"}, status=400)
    try:
        saved = snippets.save((data or {}).get("items", []))
    except OSError as exc:
        return web.json_response({"ok": False, "error": f"写不进去: {exc}"}, status=500)
    _say(f"[NAI 快捷出图] 快捷词库已保存（{len(saved)} 条）", flush=True)
    return web.json_response({"ok": True, "items": saved})


@PromptServer.instance.routes.post("/nai_quick/expand")
async def nai_quick_expand(request):
    """把提示词里的别名展开成实际词（前端那个「展开写回」按钮用）。"""
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "请求不是合法 JSON"}, status=400)
    text = (data or {}).get("text", "")
    expanded, hits = snippets.expand(text, snippets.load())
    return web.json_response({"ok": True, "text": expanded, "hits": hits})


@PromptServer.instance.routes.post("/nai_quick/debug")
async def nai_quick_debug(request):
    """前端把诊断信息送到后端日志里。

    为什么要有这条：让用户按 F12 看控制台不总顺利（F12 被键盘/浏览器吃掉、
    或者他压根不想开控制台）。前端直接把内容 POST 过来，日志文件里就有了，
    谁都能事后去翻，不用现场抄。
    """
    try:
        data = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "请求不是合法 JSON"}, status=400)
    msg = str((data or {}).get("msg", ""))[:2000]
    if msg:
        _say(f"[前端诊断] {msg}", flush=True)
    return web.json_response({"ok": True})


__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
