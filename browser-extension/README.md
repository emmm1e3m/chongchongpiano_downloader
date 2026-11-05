# 虫虫曲谱下载器

适用于 Chrome / Edge 118 及以上版本。直接在浏览器中完成导出，无需 Python、WebDriver 或本地服务。

## 安装

1. 解压插件压缩包。
2. Chrome 打开 `chrome://extensions`；Edge 打开 `edge://extensions`。
3. 开启「开发者模式」，点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的 `browser-extension` 文件夹。
4. 将「虫虫曲谱下载器」固定到浏览器工具栏。

## 使用

点击插件图标后，弹窗会自动列出当前浏览器所有窗口中已打开的受支持曲谱，勾选要下载的项目即可。也可以展开「手动输入链接」，每行粘贴一个链接。重复链接自动合并。

支持以下链接：

- 电脑版曲谱详情页，如 `https://www.gangqinpu.com/cchtml/1121785.htm`。
- 含有效 CCMZ 地址的 `https://www.gangqinpu.com/sheetplayer/web.html?url=…` 播放器。

勾选五线谱 PDF、简谱 PDF 或 MIDI，点击「开始下载」。文件保存到浏览器下载目录下的 `虫虫曲谱/曲名/`。同名文件自动加序号，不覆盖已有文件。

关闭弹窗后任务继续；重新点击插件可查看进度、失败原因及各文件结果。「停止任务」停止后续处理，已下载文件保留。下载过程中请保持浏览器运行。浏览器退出或扩展重载会中断任务，重新打开后可再次开始下载。

## 导出说明

- PDF 沿用 Python 版的播放器渲染与 A4 打印流程，分别设置 `jianpuMode=0/1`。
- 插件会创建临时后台标签页，并在处理结束后关闭。原先打开的曲谱标签页保留。
- PDF 使用浏览器的调试接口导出，因此需要 `debugger` 权限，运行时会出现浏览器调试提示。取消调试或关闭临时页会使当前文件导出失败。
- MIDI 支持 CCMZ v1 的 `data.mid` 和 v2 的 `midi.json`。v2 转换保留原始事件、通道、控制器、变速和拍号。
- 单个文件失败会显示原因，并继续尝试其它所选格式及后续曲谱。成功状态在浏览器确认文件下载完成后显示。
- 格式选项与最近一批任务保存在本机；手动输入框每次打开时为空。插件不接入第三方下载服务。

网页图标来自 [虫虫钢琴官网 favicon](https://www.gangqinpu.com/favicon.ico)，原始文件保留在 `icons/favicon.ico`。官网原图为 16×16，插件其它尺寸由该图缩放生成。

## 开发

源码使用原生 JavaScript、Manifest V3 与浏览器内置解压能力，无需构建或安装运行依赖。

```powershell
cd browser-extension
npm test
```

`background.js` 负责串行任务与 PDF 导出；`lib/links.js` 负责链接识别及文件名；`lib/ccmz.js` 负责 CCMZ 和 MIDI；`popup.*` 负责弹窗界面。

接口参考：[chrome.debugger](https://developer.chrome.com/docs/extensions/reference/api/debugger)、[chrome.downloads](https://developer.chrome.com/docs/extensions/reference/api/downloads)、[Service Worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)。
