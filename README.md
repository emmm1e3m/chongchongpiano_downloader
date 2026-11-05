# 虫虫钢琴曲谱下载器

支持浏览器插件和 Python 两种使用方式，输入虫虫钢琴电脑版曲谱链接，例如 `https://www.gangqinpu.com/cchtml/1121785.htm`。

## 浏览器插件

适用于 Chrome / Edge 118+。弹窗会自动列出已打开的受支持曲谱；勾选曲谱和导出格式，即可下载五线谱 PDF、简谱 PDF 与 MIDI。也可手动粘贴多条链接。任务在关闭弹窗后继续，进度和失败原因可在重新打开时查看。

从 [Releases](https://github.com/emmm1e3m/chongchongpiano_downloader/releases) 下载插件 ZIP，解压后在 `chrome://extensions` 或 `edge://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，选中解压得到的 `browser-extension` 文件夹。无需 Python 或驱动。源码、完整说明和测试在 [browser-extension](browser-extension/)。

## Python 脚本

`downloader_playwright.py` 是原有命令行版本。安装依赖并准备 Playwright 浏览器后运行：

```bash
python -m pip install -r requirements.txt
python -m playwright install chromium
python downloader_playwright.py
```

按提示每行输入一条电脑版曲谱链接，最后输入空行开始处理。脚本与插件分别使用各自的下载流程。

旧的 EdgeDriver 实现已停止维护，源码仍可在仓库历史版本中查阅。原理参考：[52pojie 帖子](https://www.52pojie.cn/thread-1470976-1-1.html)。
