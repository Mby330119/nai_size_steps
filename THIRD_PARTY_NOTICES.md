# 第三方组件与出处

本插件**不包含**下面这个组件的代码，只是运行时依赖它（通过 Python 接口调用）。
为了让别人拿到本插件时知道该装什么、以及那是谁的东西，这里把出处列清楚。

---

## ComfyUI-NovelAI-Cloud

- **用途**：真正跟 NovelAI 服务器对话的部分（订阅/余额查询、出图请求、参考图上传、PNG 解包）。
  本插件只提供界面与提示词处理，**没有它无法出图**。
- **作者**：Bigesila-B
- **上游**：https://github.com/Bigesila-B/ComfyUI-NovelAI-Cloud
- **本插件建议使用的 fork**：https://github.com/Mby330119/ComfyUI-NovelAI-Cloud
  （同上，只是在上游 v1.0.1 基础上修了日志编码崩溃与 429 等待两处问题，改动集中在 5 个 Python 文件）
- **许可**：MIT（版权归原作者 Bigesila-B；本插件不包含、也不重新分发它的代码）

```
MIT License

Copyright (c) 2026 Bigesila-B

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## NovelAI

出图服务本身由 NovelAI 提供（https://novelai.net）。本插件只是它的客户端，
使用需自备账号与 Persistent API Token，并遵守 NovelAI 的服务条款。

本仓库**不含**任何令牌，也不会把令牌发给除 NovelAI 官方接口以外的任何地方。
