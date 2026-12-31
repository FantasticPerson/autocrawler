# Autoplay

本地运行的公安浏览器接口与 HTML 页面采集控制台。数字证书登录仍由人工完成，采集脚本通过 `chrome-remote-interface` 连接公安浏览器暴露的 CDP 端口，在已登录页面的上下文里请求接口或抓取服务端渲染的完整 HTML 页面。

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
- 接口请求和 HTML 页面抓取都在页面上下文执行，自动携带浏览器 Cookie。
- HTML 页面会先解析为结构化对象，再交给人工 JavaScript 脚本提取列表和详情；支持自动分页、详情页抓取和统一爬取间隔；JS 动态渲染的页面可开启渲染抓取，等待 DOM 稳定后读取整个页面 HTML。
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

启动后打开 `http://127.0.0.1:3000`，进入采集任务列表：点击“一键启动 CDP”并完成人工证书登录后，可直接在列表点击“爬取”，或点击任务卡片进入详情修改配置后点击“开始爬取”；执行中可点击“停止”中止任务。

## Windows 离线包（GitHub Actions）

工作流 `.github/workflows/package-windows-offline.yml` 会在 GitHub 的 Windows 环境中安装依赖，生成可直接复制到内网的离线包。包内包含项目源码、`node_modules`、npm 离线缓存和 Windows x64 便携版 Node。

1. 将项目推送到 GitHub，打开 **Actions → Package Windows Offline Bundle → Run workflow**。
2. 等待任务成功后，在本次运行页面底部下载 `autoplay-windows-offline` artifact（GitHub 会自动压缩为 zip）。
3. 将下载的压缩包传入内网并解压，双击 `start.bat` 即可启动，不需要在内网执行 `npm install`。

只提取依赖时，复制离线包目录内的 `node_modules` 即可。需要离线重装依赖时，在离线包根目录执行：

```bat
.\node\npm.cmd ci
```

离线包内的 `.npmrc` 已配置 `offline=true` 和本地 `npm-cache` 目录，直接使用包内缓存完成安装。分包时不要包含 `config.json`、`configs.json`、`data` 和浏览器 Profile。

## 一键启动 CDP

在控制台右上角点击“一键启动 CDP”，本地 Node 服务会启动浏览器并自动探测 9222 端口。

- 自动检测本机公安浏览器、Chrome、Edge、Chromium；在 Windows 上优先检测 `%LOCALAPPDATA%\Qaxbrowser\Application\qaxbrowser.exe`，并兼容 `Program Files` 安装目录。未检测到时，可在“高级设置”的“浏览器程序路径”中填写 exe 完整路径。
- 使用独立 Profile（默认 `~/.autoplay-browser-profile`），不会接管日常浏览器；可在“浏览器 Profile 目录”中修改。
- 启动后会自动打开已填写的“会话页面 URL”（仅支持 http / https）。
- 如果 9222 端口已经可连接，不会重复启动，会提示“CDP 已连接，无需重复启动”。
- 一键启动只保存浏览器路径和 Profile 目录，不要求先填完采集配置。
- 浏览器启动后仍需人工完成数字证书登录；登录完成后确认右上角显示“CDP 已连接”，再点击“开始采集”。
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

### 任务列表与任务详情

- 首页是采集任务列表，每个采集配置对应一个任务，展示类型、目标地址、最近一次执行状态与耗时，并支持汇总统计；任务有可下载结果时卡片显示“下载”按钮，可直接下载最近一次结果（ZIP 或 JSON），也可点击“复制”复制任务。
- **任务分组**：任务详情顶部的“任务分组”输入框可填写分组名（最长 40 字，留空为“未分组”，输入框会提示已有分组）；任务列表始终平铺任务卡片，并在卡片标题旁用分组标签显示所属分组；顶部“全部 / 各分组”筛选标签可快速过滤。
- 列表页可直接点击“爬取”启动任务；执行中的任务会显示“停止”，点击后向当前采集发送中止信号，页面导航、分页、详情与附件下载循环都会响应停止，任务状态变为“已停止”且不写入结果文件。
- 点击任务卡片或“详情”进入任务详情：可修改并保存配置、新建/复制/重命名/删除任务、使用 HTML 调试，并查看该任务的历史执行记录；点击历史某次执行可切换查看对应日志与结果。
- 同一任务执行中不能重复启动（接口返回 `409 TASK_ALREADY_RUNNING`）；`GET /api/configs/<id>` 读取任务配置，`POST /api/runs/<runId>/stop` 停止任务。
- **任务队列与历史持久化**：同一时刻只执行一个采集任务，其余任务按提交顺序排队（状态“排队中”），前一个结束后自动开始；任务执行记录（含结果与下载链接）持久化到 `runs.json`（默认与 `config.json` 同目录，`RUNS_PATH` 可覆盖，已加入 `.gitignore`），最多保留 100 条；服务重启后历史任务与下载仍可用，重启前未完成的任务标记为失败（`SERVER_RESTARTED`）。

### 采集配置字段

- **配置类型**：新建配置时先选择“接口采集”或“HTML 页面采集”，创建后不可修改；旧配置默认按“接口采集”兼容。需要切换类型时请新建或复制配置。
- **任务分组**：可选，最长 40 个字符，用于任务列表分组与筛选；留空归入“未分组”。
- **会话页面 URL**：用来检查登录态、建立同源上下文以及一键启动时打开的页面，必须是完整 URL。
- **请求方法**：支持 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD`。
- **请求接口地址 / 列表页面 URL**：接口采集填接口地址；HTML 页面采集填列表页面 URL。都支持相对地址或同源绝对地址，跨域地址可能被 CORS 拦截。
- **请求参数**：按行配置 key/value，按顺序追加到 URL 的 query string。
- **请求头**：按行配置 Header。常见名称（Accept、Content-Type、Authorization、Cookie、Token 等）和常见 Accept / Content-Type 值可点击输入框右侧 ▾ 选择，也可直接手动输入。Token 等敏感值只用于当前请求，结果文件中会脱敏。
- **请求体**：非 `GET` / `HEAD` 生效，支持 `JSON`、`表单`、`纯文本` 三种发送格式（列表与详情请求均可选）。输入可以直接填 JSON，也可以填 `a=1&b=2`，发送前会按所选格式自动转换：选择 `JSON` 时表单字符串会转成 JSON 对象；选择 `表单` 时 JSON 对象（或 `[{ "key": "...", "value": "..." }]` 数组）会转成 URL-encoded；选择 `纯文本` 时原样发送。未配置 `Content-Type` 时自动补对应类型，已配置时以请求头为准。`Accept` 表示期望的响应格式，`Content-Type` 才描述请求体格式，两者没有强制一致关系；默认都为 JSON。
- **登录失效关键字**：默认 `login, 登录, 认证`，用于识别页面跳转到登录页或接口返回登录页。
- **失败重试次数 / 重试间隔**：详情页、列表接口、HTML 页面请求与附件下载遇到网络错误、超时或 5xx 时自动重试；次数范围 `0--5`（默认 `2`），间隔范围 `0--10000` 毫秒（默认 `800`）。登录失效、4xx 与脚本错误不重试。
- **执行后保留采集标签页**：默认关闭。开启后任务结束不会关闭采集标签页，再次执行会复用该标签页：可以先在该标签页按 F12 打开 Network，再回到控制台重跑一次即可观察实际请求。关闭开关后再次执行会清理上一次保留的标签页。实际发出的请求信息也会显示在控制台“响应结果”的“查看实际请求”中。
- **浏览器程序路径**：留空自动检测公安浏览器 / Chrome / Edge / Chromium；Windows 默认优先识别 `%LOCALAPPDATA%\Qaxbrowser\Application\qaxbrowser.exe`，也可手动填写 exe 完整路径。
- **浏览器 Profile 目录**：留空使用 `~/.autoplay-browser-profile`，建议使用独立目录存放浏览器会话数据。

### HTML 页面采集（静态响应与渲染抓取）

HTML 页面采集有两种取数方式。默认的静态模式在页面上下文用 `fetch` 请求列表页原始 HTML（适合服务端直接渲染完整内容的页面）；渲染模式会用浏览器真实打开每一页，等 DOM 稳定后读取 `document.documentElement.outerHTML`（适合列表和分页由 JS 动态渲染的页面）。两种方式拿到 HTML 后走同一套结构化与脚本解析：

```text
抓取完整 HTML -> DOMParser 解析 -> 结构化对象 -> 人工 JS 脚本 -> 列表项 / 详情数据
```

- **列表页面 URL**：HTML 列表页地址，支持相对路径和同源绝对地址；请求参数、请求头、请求体和请求方法复用上方配置。
- **列表解析脚本**：必须是合法函数表达式，支持 `async`。返回 `{ items, nextUrl?, hasNext?, totalPages? }`，也可以直接返回数组；每条列表项可用 `detailUrl`（或自定义详情 URL 字段）指向详情页。
- **默认提取**：列表脚本留空时，会尝试从重复 DOM 分组提取条目和链接，并自动识别下一页；复杂页面建议写人工脚本，字段更稳定。
- **结果文件保留调试信息（`saveRaw`）**：默认关闭，结果文件只保存业务数据（列表项 `items`、分页统计、详情提取结果）；开启后额外保存浏览器信息、会话页快照、请求摘要、响应详情（`headers`、`extracted`、`structured`、`html`）与每页完整记录，便于排查。字段统一为 `extracted`（脚本输出）与 `structured`（结构化对象），不再使用 `data` 字段。
- **详情解析脚本**：入参与列表脚本相同，额外提供 `ctx.item`（当前列表项）和 `ctx.index`；返回值需可序列化为 JSON，留空时保存整页结构化对象。脚本访问了 `ctx` 中不存在的字段（如 `ctx.content`）时不会中断任务，会在日志和结果条目的 `warnings` 中给出字段名提示。

#### HTML 渲染抓取（JS 动态渲染页面）

当列表或分页由前端 JS 动态渲染、原始 HTML 只是空壳时，在 HTML 页面采集配置中开启“渲染抓取”：

- **取数流程**：每页先 `Page.navigate` 打开目标 URL（自动模式为下一页链接，页码模板模式按页码拼 URL），等页面加载完成后轮询 DOM 指纹，连续 `stableMs` 内无变化视为稳定，再执行 `document.documentElement.outerHTML` 抓取并解析。
- **稳定判定时长（`stableMs`）**：范围 `100--60000`，默认 `800` 毫秒；DOM 连续这么久没有变化才认为渲染完成。
- **等待稳定超时（`timeoutMs`）**：范围 `500--180000`，默认 `15000` 毫秒；超时后不会失败，仍会抓取当前页面 HTML 继续解析，日志提示超时，并在结果页记录 `render.settled: false`。
- **稳定检测间隔（`pollMs`）**：范围 `50--5000`，默认 `200` 毫秒；轮询 DOM 指纹的间隔。
- **等待选择器（`selector`）**：可选；列表页专用，填写后需等该元素出现且 DOM 稳定才抓取，例如 `.list-table tbody tr`，适合列表渲染明显晚于页面加载的场景；详情页不会复用该选择器。
- **详情等待选择器（`detailSelector`）**：可选；开启详情采集时对详情页生效，例如 `.detail-content`；留空则详情页只按 DOM 稳定判断。
- **iframe 内联**：抓取前会把页面中的 iframe（含多级嵌套）内容内联进顶层 DOM，包在 `<div data-iframe-src="..." data-iframe-inlined="true">` 中，结构化对象与解析脚本的 `ctx.select` / `ctx.doc` 都能直接命中，iframe 内相对链接会按 iframe 地址补全为绝对地址。渲染模式下同源 iframe 直接读取 `contentDocument`（并递归其内部可访问的子 iframe），跨域 iframe 通过 CDP 帧上下文与 OOPIF target 读取，跨域帧内部继续嵌套的 iframe 也会递归内联；静态模式在页面上下文 `fetch` iframe 地址（同源嵌套可正常内联，跨域且无 CORS 允许时会失败，此类页面请开启渲染抓取）。等稳定指纹与选择器检查同样覆盖同源与跨域嵌套 iframe。读取失败的 iframe 不中断任务，会在结果的 `frames` 数组记录 `{ src, url, inlined: false, reason }` 并输出日志。
- **字符集解码**：静态 HTML 抓取、静态 iframe 内联与接口请求会先读取 `arrayBuffer`，按响应头 `charset` 或 HTML `<meta charset>` / XML 声明检测字符集（支持 GBK / GB2312 / GB18030 / UTF-8 等）后再用 `TextDecoder` 解码，避免内网 GBK 页面乱码；渲染模式由浏览器原生解码。
- **分页限制**：渲染模式通过 URL 导航翻页，要求每一页有独立 URL（自动模式的下一页链接，或页码模板中的 `{{page}}` / 页码参数）；仅靠点击按钮且 URL 不变的翻页无法用渲染模式处理。页码模板分页时页码必须体现在页面 URL 或参数中，配置校验会拦截只写在请求体或 Header 里的页码模板。
- **详情页**：开启详情采集后，详情页同样走渲染抓取（打开详情 URL → 等稳定 → 抓整页 HTML → 执行详情脚本），等待选择器使用 `detailSelector`。渲染模式下详情页复用同一个采集标签页导航，所以详情并发数会按 1 串行执行（保留同源标签页的登录态，也避免多个页面导航互相打断），配置的并发数大于 1 时以 1 为准并在日志提示。

结构化对象字段包括：`url`、`title`、`lang`、`canonicalUrl`、`meta`、`headings`、`text`、`links`、`images`、`tables`、`lists`、`forms`、`htmlLength`、`nextUrl`。列表和详情脚本都可从 `ctx` 读取：

- `ctx.structured` / `ctx.data`：完整结构化对象
- `ctx.doc`、`ctx.html`、`ctx.url`、`ctx.stage`：DOM、原始 HTML、实际页面地址与当前阶段（`list` / `detail`）
- `ctx.title`、`ctx.text`、`ctx.meta`、`ctx.headings`、`ctx.links`、`ctx.images`、`ctx.tables`、`ctx.lists`、`ctx.forms`
- `ctx.nextUrl`：自动识别出的下一页地址
- `ctx.index`、`ctx.page`、`ctx.item`：当前页码 / 序号与列表项
- `ctx.resolveUrl(href)`、`ctx.select(selector)`、`ctx.selectAll(selector)`：地址解析与 DOM 查询辅助方法

列表脚本示例：

```js
(ctx) => {
  const items = ctx.selectAll('table.result tbody tr').map((row) => {
    const link = row.querySelector('a[href]');
    return {
      id: row.children[0]?.textContent.trim(),
      title: link?.textContent.trim(),
      detailUrl: link?.href
    };
  });
  const next = ctx.select('a[rel="next"]');
  return {
    items,
    nextUrl: next?.getAttribute('href') || null,
    hasNext: Boolean(next)
  };
}
```

详情脚本示例：

```js
(ctx) => ({
  id: ctx.item.id,
  title: ctx.select('h1')?.textContent.trim(),
  content: ctx.structured.text,
  attachments: ctx.selectAll('.attachments a').map((link) => ({
    name: link.textContent.trim(),
    url: ctx.resolveUrl(link.getAttribute('href'))
  }))
})
```

#### HTML 调试（查看实际解析的 HTML 并调脚本）

HTML 配置的“HTML 结构化与列表解析脚本”右上角有“调试 HTML 与脚本”按钮。调试面板按当前表单配置（未保存也生效）走与正式采集完全一致的取数路径，抓取一次页面并把**实际被解析的那份 HTML** 显示在左侧：静态模式是响应原文，开启渲染抓取时是页面稳定后的 `document.documentElement.outerHTML`。到这里调脚本，看到的 DOM 与正式解析时一致，不用再去浏览器里对照页面。

- **调试目标**：可选列表页或详情页；详情页需填写一条列表项的详情 URL（支持相对路径）。列表页抓取第一页（页码模板模式按起始页）。
- **运行脚本**：修改右侧脚本后点击“运行脚本”，会在已抓取的同一份 HTML 上用浏览器内 `DOMParser` 和同一套解析逻辑重跑，不重新抓取；结果区展示脚本输出（`extracted`），脚本报错或语法错误会在错误条中显示。
- **应用到配置**：把当前调试脚本写回对应表单字段（列表脚本或详情脚本），之后记得点击“保存配置”。
- **调试快照**：每次“抓取 HTML”会在服务进程内存中保留最近 10 份快照（以 `debugId` 引用），服务重启或快照过期后需重新抓取。
- **接口**：`POST /api/html/debug/capture`（抓取并返回 HTML、结构化摘要、脚本结果）与 `POST /api/html/debug/parse`（按 `debugId` 与脚本重跑解析）。

#### HTML 自动分页与爬取间隔

HTML 自动分页支持两种方式：

- **自动识别下一页**：优先跟随列表脚本返回的 `nextUrl`，其次识别页面中的 `<link rel="next">`、`<a rel="next">` 或“下一页 / 下页 / 后一页 / next”等链接。脚本返回 `hasNext: false`、`totalPages` 达到上限、无下一页、下一页地址重复或达到最大页数时停止。
- **页码模板**：从起始页开始递增请求，可在列表页面 URL、参数、Header 或请求体中使用 `{{page}}` 占位符；未写占位符时，会自动更新与“页码参数名”同名的字段。
- **最大页数**：范围 `1--1000`，默认 `20`，用于防止分页死循环。
- **爬取间隔（毫秒）**：范围 `0--60000`，默认 `1000`；分页请求与详情请求共用该间隔，并发采集时每个并发通道独立等待。

分页过程中某一页出现 HTTP 错误、网络错误、脚本错误或登录失效会中止任务，并返回失败页码、实际请求和响应。关闭自动分页时只抓取单个列表页。

#### HTML 详情页采集

开启后会在列表采集（含全部分页）完成后，逐条抓取详情页并复用同一套结构化与详情脚本：

- **详情 URL 字段**：从每条列表项中按点号路径读取 URL，默认 `detailUrl`，如 `link.href`；相对地址按所在列表页地址解析。
- **条目 ID 字段**：默认 `id`，用于替换详情 URL 模板中的 `{{id}}`。
- **详情 URL 模板**：可选；填写后优先按模板生成 URL，必须包含 `{{id}}`。模板可写绝对地址，也可写相对列表页的路径。
- **详情并发数**：范围 `1--10`，默认 `1`；详情请求为 GET，复用列表请求头并自动携带浏览器 Cookie。开启渲染抓取时详情页复用同一采集标签页，实际并发固定为 1。

单条详情失败（HTTP 错误、网络错误或详情脚本执行失败）不会中断整批任务，会记录到该条目的 `error` 字段并继续；列表项缺少 ID / 详情 URL 时跳过并计入 `skipped`；详情页返回 401 / 403 或登录页时立即中止整批任务并提示重新登录。

**详情附件下载**（`detail.attachments.enabled`，默认关闭）：哪些文件要下载完全由详情脚本决定——脚本在返回值里给出附件字段（默认 `attachments`），每项可以是 URL 字符串，或 `{ name, url }` 对象：

```js
(ctx) => ({
  title: ctx.select('h1')?.textContent.trim(),
  attachments: ctx.selectAll('.attachments a').map((link) => ({
    name: link.textContent.trim(),
    url: link.getAttribute('href')
  }))
})
```

- 下载优先在页面上下文用 `fetch`（自动携带浏览器 Cookie，并尽量携带详情页 Referer）完成；附件与详情页跨域或页面 `fetch` 被 CORS 拦截时，自动回落通过 CDP `Network` 域下载（同样携带 Cookie 与详情页 Referer），不经过系统下载器；相对附件地址按详情页地址解析。
- 附件返回 401 / 403 或 200 登录页（命中登录失效关键字）时立即以 `AUTH_REQUIRED` 中止整批任务并提示重新登录；网络错误/超时/5xx 按“失败重试次数”重试。
- 默认保存到 `<结果目录>/attachments/<任务时间戳>/`，文件名优先用脚本给的 `name`（无扩展名时按响应类型或 URL 补全），其次 `Content-Disposition` 文件名，最后 URL 文件名；非法字符、Windows 保留名（`CON`/`NUL`/`COM1` 等）、超长路径自动处理；同一任务内不同详情的同名附件共享去重计数（`年报.pdf`、`年报 (2).pdf`），不会互相覆盖。
- 单文件默认上限 50 MB（`maxSizeMb`，范围 1--200），超限记为失败并跳过；单条附件失败只在该条 `attachments` 里记 `error`，不影响详情与其余附件。
- 结果写在每条详情的 `attachments` 数组里：成功项 `{ name, url, file, sizeBytes, ok: true }`，失败项 `{ name, url, ok: false, error }`；`file` 是相对结果目录的路径。
- 附件保存目录（`dir`，默认 `attachments`）必须为结果目录下的相对路径，不能是绝对路径或包含 `..`。
- 有成功下载附件时，控制台的“下载结果包（ZIP）”会把结果 JSON 与 `attachments/...` 一起打包下载；没有附件时仍直接下载结果 JSON。

### 结果上传 FTP

每个任务可在配置底部的“结果上传 FTP”区域开启自动上传（`ftp.enabled`，默认关闭）：

- **FTP 地址**：填写 `ftp://host:port` 或 `ftps://host:port`，未写端口时默认 `21`（ftps 默认 `990`）。
- **用户名 / 密码**：仅保存在本地 `configs.json` / `config.json` 中（两者都在 `.gitignore` 内）；不会写入结果文件、任务日志或接口返回，日志与错误信息中的密码会被脱敏为 `***`。
- **远程目录（`ftp.remoteDir`）**：默认留空上传到登录后的根目录；填写后不存在会自动创建（如 `/autoplay`），不能包含 `..`。
- **上传内容**：采集成功后自动上传；HTML 结果带附件时上传 ZIP 结果包（结果 JSON + `attachments/...`），否则上传 JSON 结果文件；文件名与本地结果文件同名。
- **上传状态**：写入运行结果的 `ftpUpload` 字段（成功为 `{ ok: true, host, port, fileName, remotePath, sizeBytes, durationMs, uploadedAt }`，失败为 `{ ok: false, error: { code, message } }`），并在控制台日志与“响应结果”中展示；上传失败不影响本地采集结果。
- **测试连接**：配置区“测试 FTP 连接”按钮调用 `POST /api/ftp/test`，只建立控制连接并读取当前目录，不上传文件。
- **手动上传**：结果面板的“上传到 FTP”按钮调用 `POST /api/runs/<runId>/upload-ftp`，使用当前表单中的 FTP 设置重新上传该次结果。
- FTP 为明文协议，若网络环境不受信任建议使用 `ftps://` 或仅在可信内网启用。

### 接口自动分页：按总数请求全部列表

在“自动分页”区域打开开关后，首次请求会读取响应中的总数，自动计算总页数并依次请求其余页码，最后合并全部列表项：

- **总数路径**：首次响应中总数的点号路径，如 `total` 或 `data.total`。总数可以是数字或纯数字字符串，必须是有效非负整数，否则任务会以 `PAGINATION_TOTAL_NOT_FOUND` 或 `PAGINATION_TOTAL_INVALID` 失败。
- **页码参数名**：默认 `page`。请求中未写占位符时，会自动更新同名的 query、Header、URL query、JSON 顶层字段或表单字段（保留原字段的字符串 / 数字类型）；也支持在 URL、参数、Header、请求体任意位置使用 `{{page}}`。
- **每页条数参数名**：可选，如 `pageSize`。会自动更新请求中的同名字段；也可使用 `{{pageSize}}` 占位符。
- **每页条数**：用于计算 `总页数 = 向上取整（总数 / 每页条数）`，范围 `1--10000`。例如总数 25、每页 10 条，会请求 3 页。
- **起始页**：首次请求使用的页码，默认 `1`，也支持从 `0` 开始。后续页码依次递增到 `起始页 + 总页数 - 1`。

分页请求会依次执行，某一页出现 HTTP 错误、网络错误或登录失效会中止任务，并在错误详情中返回失败页码、实际请求和响应；列表响应不是 JSON 时返回 `PAGINATION_RESPONSE_NOT_JSON`。关闭自动分页时仍保持原来的单次列表请求行为。

### 接口两步采集：列表 + 详情

在“详情采集”区域打开开关后，一次任务会先请求上面的列表接口（如开启自动分页则先合并全部页），再按列表中的 ID 逐条请求详情接口：

- **列表数据路径**：列表响应中数组的点号路径，如 `data.rows`；留空表示响应根节点就是数组。
- **条目 ID 字段**：每条列表项中 ID 的字段路径，如 `id` 或 `record.id`。
- **详情请求**：独立配置请求方法、接口地址、请求参数、请求头和请求体。接口地址、参数、请求头或请求体中必须包含占位符 `{{id}}`，请求时会替换为当前条目的 ID；未填写 `{{id}}` 时配置校验不通过。
- **复制列表请求头**：把列表请求头按同名不覆盖的方式复制到详情请求头，适合两个接口需要相同 Token 的场景。
- **并发数**：同时进行的详情请求数，范围 `1--10`，默认 `2`。
- **每条间隔（毫秒）**：同一并发通道两次详情请求之间的等待时间，默认 `200`。

详情采集行为：单条详情失败（HTTP 错误或网络错误）不会中断整批任务，会记录到该条目的 `error` 字段并继续；列表项缺少 ID 字段时跳过并计入 `skipped`；详情接口返回 401 / 403 或登录页时立即中止整批任务并提示重新登录。列表响应不是合法 JSON、数组路径不存在等结构问题会直接以 `LIST_PARSE_FAILED` 失败。启用自动分页时，详情采集使用合并后的全部列表项。

## 多配置管理

每个采集任务对应一套采集配置，适合“不同接口列表 + 各自详情请求”或“多个 HTML 列表页 + 各自解析脚本”等场景。每个任务都有固定类型（`api` 或 `html`），创建后不可修改：

- **进入**：在任务列表点击任务卡片或“详情”，进入任务详情编辑配置。
- **新建**：在任务列表右上角点击“新建任务”，选择任务类型后创建空白任务并进入详情；当前有未保存修改时会先确认。
- **复制**：在任务列表的任务卡片上点击“复制”，把该任务已保存的全部设置复制成新任务并进入详情，名称可在弹窗中修改。
- **重命名 / 删除**：在任务详情的任务管理区操作；重命名只修改名称，删除后返回任务列表，为防误删至少保留一个任务。
- 编辑表单后会出现“有未保存修改”提示；返回列表或新建前会提醒，避免修改丢失。

本地保存关系如下：

- `configs.json`：保存全部配置和当前激活的 `activeId`，是配置管理的真源。
- `config.json`：始终镜像当前激活配置，保持命令行运行和旧版本兼容。
- 首次升级时，如果只有旧的 `config.json`，会自动迁移为“默认配置”，无需手动转换。

点击“保存配置”只更新当前激活配置；点击“开始采集 / 开始抓取 HTML”也会先把当前表单保存到当前激活配置。`configs.json` 与 `config.json` 都已加入 `.gitignore`，其中可能包含 Token 等敏感 Header，不要提交或外传。

## 结果文件

每次成功请求在 `data/` 下生成 `crawl-YYYYMMDD-HHMMSS-xxxx.json`，包含：

- 请求信息（Header 已脱敏）
- 当前会话页面 URL 和标题
- HTTP 状态、响应头
- JSON 或文本响应内容
- 耗时和浏览器版本
- 启用自动分页时额外包含 `pagination`：`total`、`totalPages`、`pageSize`、`startPage`、`endPage`、`requestedPages`、`pages`（每页状态、地址、耗时、条数与请求 / 响应）以及合并后的 `items`
- 启用详情采集时额外包含 `detail`：`total`、`succeeded`、`failed`、`skipped` 统计和 `items` 数组；每个条目包含 `index`、`id`、`ok`、`status`、`durationMs`、`request`、`response`（完整详情数据）或 `error`
- HTML 采集结果默认只保存业务数据：`id`、`startedAt`、`finishedAt`、`durationMs`、`configType`、列表脚本输出 `items`，以及开启时的 `pagination` 统计（`enabled`、`mode`、`maxPages`、`totalPages`、`requestedPages`、`stopReason`、`itemCount`）与 `detail` 业务数据（`total`、`succeeded`、`failed`、`skipped`、`items`）
- `detail.items` 每条默认保留 `{ index, id, ok, extracted, structured }`（`extracted` 为详情脚本输出，脚本留空时为整页结构化对象；`structured` 为整页结构化对象，即使脚本只返回 `attachments` 也会保留页面正文），失败项为 `{ index, id, ok: false, error }`；页面含 iframe 时带 `frames` 数组（`src`、`url`、`inlined`、`reason`），脚本访问不存在的 `ctx` 字段时带 `warnings` 数组，开启附件下载后成功项额外带 `attachments` 数组（`name`、`url`、`file`、`sizeBytes`、`ok` 或 `error`）；不包含 `response`、`request`、`url`、`headers`、`html`
- 启用 FTP 上传时，结果顶层额外带 `ftpUpload` 记录上传结果（见“结果上传 FTP”），其中不包含用户名和密码。
- 默认结果不再包含 `response`/`request`/`page`/`browser`，也不会出现 `response.extracted.items` 与 `items` 重复的列表数据
- 开启 `html.saveRaw` 后额外写入调试信息：`browser`、`page`（会话页快照）、`request`（第一页请求摘要）、`response`（第一页响应，含 `extracted`、`structured`、`html`；开启分页时为第一页元信息，避免与 `pagination.pages[0]` 重复）、`pagination.pages`（每页完整记录，含 `request`、`response`、`render`）、`detail` 的配置回显与每条详情的 `url`、`status`、`durationMs`、`request`、`response`

控制台会展示列表响应预览、分页统计、详情统计以及实际发出的请求（Method、完整 URL、脱敏后的 Header、Body），完整列表、各页数据与逐条详情通过“下载原始结果”导出。

## 命令行运行

配置已通过控制台保存后，可以直接执行（命令行使用当前激活配置的镜像 `config.json`）：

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
- `CONFIGS_PATH`：多配置库文件路径，默认与 `CONFIG_PATH` 同目录的 `configs.json`。

## 开发验证

```bash
npm test
npm run check
```

`npm test` 覆盖配置标准化与类型不可修改、多配置迁移与管理、非法请求体、登录态识别、请求表达式生成、接口自动分页（总数计算、占位符、后续页失败）、接口两级采集（路径提取、`{{id}}` 占位符、并发与登录失效中止）、HTML 结构化与脚本执行、HTML 自动 / 模板分页、详情并发与失败继续、渲染抓取（页面稳定等待、load 超时回退、超时兜底、渲染表达式与分页导航）、HTML 调试（实际 HTML 抓取、脚本重跑与语法错误识别）、详情附件下载（字段读取、跨详情去重、跨域 Network 下载、登录页中止、超限与失败继续）、iframe 内联与跨域选择器探针、GBK 字符集解码、失败重试、结果落盘开关（默认仅业务数据与 saveRaw 调试信息）、停止信号中止采集、FTP 配置校验与上传（JSON/ZIP、目录创建、失败脱敏），以及浏览器路径、Profile 和启动参数解析；`npm run check` 检查服务端、浏览器启动模块、FTP 上传模块、HTML 运行时与前端脚本语法。

## 安全与限制

- 数字证书登录、UKey、PIN 输入不能自动化，必须人工在采集机上完成。
- 登录失效时任务会失败并提示重新登录，不会尝试绕过认证。
- 当前使用的 `/json/*` 接口和 `Page`、`Runtime` 等 CDP 能力在 Chromium 102 中均已存在，`chrome-remote-interface@0.34.0` 与 Chrome 102 的协议层兼容；`--remote-allow-origins=*` 是较新版本才使用的参数，Chrome 102 不依赖它，保留该参数是为了兼顾新版 Chromium。
- 公安浏览器可能自行关闭远程调试或修改协议行为，因此仍需在内网机器实测；若一键启动后 15 秒内未打开 9222，请改用手动启动命令并排查安全策略。
- `9222` 只应监听本机，不要把调试端口暴露到内网其他机器。
- 本工具默认只监听 `127.0.0.1`，一键启动接口只接受同源请求；如需远程访问，需要额外增加身份认证和访问控制。
- 接口与 HTML 页面必须允许在公安浏览器已登录页面上下文中访问；跨域或受 CSP 限制的地址需要单独处理。
