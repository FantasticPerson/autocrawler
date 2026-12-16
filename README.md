# Autoplay

本地运行的公安浏览器接口采集控制台。数字证书登录仍由人工完成，采集脚本通过 `chrome-remote-interface` 连接公安浏览器暴露的 CDP 端口，在已登录页面的上下文里请求接口。

## 工作方式

```text
本地浏览器打开控制台
        |
        v
Node 本地服务（一键启动浏览器、配置、任务、日志、结果）
        |
        v
公安浏览器 127.0.0.1:9222（人工完成证书登录）
```

- 不需要 Python。
- 不启动 Playwright 自带 Chromium，直接复用公安浏览器进程。
- 网页可一键启动公安浏览器、Chrome、Edge 或 Chromium，并打开 9222 调试端口；采集完成后也可一键关闭。
- 请求在页面上下文执行，自动携带浏览器 Cookie。
- 结果保存为本地 JSON 文件，敏感请求头不会写入结果文件。

## 运行前提

1. Windows 机器可以运行 Node.js 18 及以上版本。推荐使用便携版 Node，不安装。
2. 浏览器基于 Chrome / Chromium 且支持远程调试；公安浏览器路径已内置自动检测，也可在高级设置中手动指定 exe 完整路径。
3. 人工完成数字证书登录。证书、UKey 和 PIN 仍由人工操作。

## 快速开始

### 方式一：便携 Node

1. 在外网机器把 Windows x64 便携版 Node.js 解压到本项目的 `node\` 目录，确保存在 `node\node.exe`。
2. 在外网机器执行 `npm install`，把生成的 `node_modules` 一起复制到内网项目目录。
3. 双击 `start.bat`。
4. 打开 `http://127.0.0.1:3000`，点击右上角“一键启动 CDP”。
5. 在新打开的浏览器中人工完成数字证书登录。

也可以使用 GitHub Actions 在联网环境自动生成完整离线包，见下方“Windows 离线包”。

### 方式二：机器已有 Node

```bash
npm install
npm start
```

启动后打开 `http://127.0.0.1:3000`，点击“一键启动 CDP”并完成人工证书登录。需要重新采集时，保持浏览器不关闭，刷新控制台或重新点击“开始请求接口”。

## Windows 离线包（GitHub Actions）

工作流 `.github/workflows/package-windows-offline.yml` 会在 GitHub 的 Windows 环境中安装依赖，生成可直接复制到内网的离线包。包内包含项目源码、`node_modules`、npm 离线缓存和 Windows x64 便携版 Node。

1. 将项目推送到 GitHub，打开 **Actions → Package Windows Offline Bundle → Run workflow**。
2. 等待任务成功后，在本次运行页面底部下载 `autoplay-windows-offline` artifact（GitHub 会自动压缩为 zip）。
3. 将下载的压缩包传入内网并解压，双击 `start.bat` 即可启动，不需要在内网执行 `npm install`。

只提取依赖时，复制离线包目录内的 `node_modules` 即可。需要离线重装依赖时，在离线包根目录执行：

```bat
.\node\npm.cmd ci
```

离线包内的 `.npmrc` 已配置 `offline=true` 和本地 `npm-cache` 目录，直接使用包内缓存完成安装。分包时不要包含 `config.json`、`data` 和浏览器 Profile。

## 一键启动 CDP

在控制台右上角点击“一键启动 CDP”，本地 Node 服务会启动浏览器并自动探测 9222 端口。

- 自动检测本机公安浏览器、Chrome、Edge、Chromium；在 Windows 上优先检测 `%LOCALAPPDATA%\Qaxbrowser\Application\qaxbrowser.exe`，并兼容 `Program Files` 安装目录。未检测到时，可在“高级设置”的“浏览器程序路径”中填写 exe 完整路径。
- 使用独立 Profile（默认 `~/.autoplay-browser-profile`），不会接管日常浏览器；可在“浏览器 Profile 目录”中修改。
- 启动后会自动打开已填写的“会话页面 URL”（仅支持 http / https）。
- 如果 9222 端口已经可连接，不会重复启动，会提示“CDP 已连接，无需重复启动”。
- 一键启动只保存浏览器路径和 Profile 目录，不要求先填完接口配置。
- 浏览器启动后仍需人工完成数字证书登录；登录完成后确认右上角显示“CDP 已连接”，再点击“开始请求接口”。
- 采集完成后点击“关闭 CDP”，会退出整个调试浏览器窗口并释放 9222 端口；下次采集需要重新启动，可能需要重新完成证书登录。

CDP 是浏览器进程内部的调试服务，不能对运行中的浏览器单独开关。要停止 CDP，只能退出带 `--remote-debugging-port` 启动的浏览器；网页上的“关闭 CDP”就是执行这一操作，不是只断开脚本连接。

启动参数如下：

```text
--remote-debugging-port=9222
--user-data-dir=<Profile 目录>
--remote-allow-origins=*
--no-first-run
--no-default-browser-check
```

Windows 下路径请填写实际 exe 文件，不要填写 `.lnk` 快捷方式。内网公安浏览器通常位于：

```text
C:\Users\win10\AppData\Local\Qaxbrowser\Application\qaxbrowser.exe
```

如果换了 Windows 账号，路径中的 `win10` 会替换成当前用户名；程序会自动通过 `%LOCALAPPDATA%` 定位，无需手动改配置。如果内网安全策略不允许 Node 拉起浏览器，可以继续手动启动：

```bat
"%LOCALAPPDATA%\Qaxbrowser\Application\qaxbrowser.exe" --remote-debugging-port=9222 --user-data-dir="C:\autoplay-browser-profile" --remote-allow-origins=*
```

浏览器启动后先人工完成证书登录，再确认端口可用：

```powershell
Invoke-RestMethod http://127.0.0.1:9222/json/version
```

能看到 `Browser`、`Protocol-Version` 和 `WebSocketDebuggerUrl` 即表示 CDP 可用。

## 控制台配置

- **会话页面 URL**：用来检查登录态、建立同源上下文以及一键启动时打开的页面，必须是完整 URL。
- **请求方法**：支持 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD`。
- **请求接口地址**：支持 `/api/list` 相对地址或同源绝对地址。跨域地址可能被 CORS 拦截。
- **请求参数**：按行配置 key/value，按顺序追加到 URL 的 query string。
- **请求头**：按行配置 Header。Token 等敏感值只用于当前请求，结果文件中会脱敏。
- **请求体**：非 `GET` / `HEAD` 生效。未配置 `Content-Type` 时默认按 JSON 发送。
- **登录失效关键字**：默认 `login, 登录, 认证`，用于识别页面跳转到登录页或接口返回登录页。
- **浏览器程序路径**：留空自动检测公安浏览器 / Chrome / Edge / Chromium；Windows 默认优先识别 `%LOCALAPPDATA%\Qaxbrowser\Application\qaxbrowser.exe`，也可手动填写 exe 完整路径。
- **浏览器 Profile 目录**：留空使用 `~/.autoplay-browser-profile`，建议使用独立目录存放浏览器会话数据。

点击“开始请求接口”时，当前表单配置会保存到本地 `config.json`。该文件已加入 `.gitignore`，其中可能包含 Token 等敏感 Header，不要提交或外传。

## 结果文件

每次成功请求在 `data/` 下生成 `crawl-YYYYMMDD-HHMMSS-xxxx.json`，包含：

- 请求信息（Header 已脱敏）
- 当前会话页面 URL 和标题
- HTTP 状态、响应头
- JSON 或文本响应内容
- 耗时和浏览器版本

控制台只展示预览，完整响应通过“下载原始结果”导出。单次运行只请求一个接口，分页循环可在后续按业务接口参数扩展。

## 命令行运行

配置已通过控制台保存后，可以直接执行：

```bash
npm run crawl
```

也可以通过环境变量指定端口和配置文件：

```bash
CDP_PORT=9222 CONFIG_PATH=./config.json npm run crawl
```

## 环境变量

- `PORT`：控制台端口，默认 `3000`。
- `HOST`：控制台监听地址，默认 `127.0.0.1`。
- `CDP_PORT`：公安浏览器调试端口，默认 `9222`。
- `CONFIG_PATH`：配置文件路径，默认项目根目录 `config.json`。

## 开发验证

```bash
npm test
npm run check
```

`npm test` 覆盖配置标准化、非法请求体、登录态识别、请求表达式生成以及浏览器路径、Profile 和启动参数解析；`npm run check` 检查服务端、浏览器启动模块与前端脚本语法。

## 安全与限制

- 数字证书登录、UKey、PIN 输入不能自动化，必须人工在采集机上完成。
- 登录失效时任务会失败并提示重新登录，不会尝试绕过认证。
- 当前使用的 `/json/*` 接口和 `Page`、`Runtime` 等 CDP 能力在 Chromium 102 中均已存在，`chrome-remote-interface@0.34.0` 与 Chrome 102 的协议层兼容；`--remote-allow-origins=*` 是较新版本才使用的参数，Chrome 102 不依赖它，保留该参数是为了兼顾新版 Chromium。
- 公安浏览器可能自行关闭远程调试或修改协议行为，因此仍需在内网机器实测；若一键启动后 15 秒内未打开 9222，请改用手动启动命令并排查安全策略。
- `9222` 只应监听本机，不要把调试端口暴露到内网其他机器。
- 本工具默认只监听 `127.0.0.1`，一键启动接口只接受同源请求；如需远程访问，需要额外增加身份认证和访问控制。
- 接口必须允许在公安浏览器已登录页面上下文中访问；跨域或受 CSP 限制的接口需要单独处理。
