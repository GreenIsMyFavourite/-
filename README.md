# 万能抓取（OmniGrab）· 通用视频下载器

一个本地运行的 Electron 桌面视频下载器：粘贴视频页面链接即可解析标题、封面、时长与可选清晰度（含预估体积），选好画质一键加入下载队列。底层不重复造轮子，直接集成成熟的现成工具：

- **yt-dlp**：负责 1800+ 站点的解析与下载（YouTube、哔哩哔哩、抖音、TikTok、X、Instagram、Vimeo 等，具体以 yt-dlp 支持的站点为准）。
- **FFmpeg**：负责高清音视频合并、音频提取转码（MP3 / M4A / FLAC / WAV）、字幕/封面/元数据嵌入，以及原生 HLS / DASH 链路的合并。
- **Deno**：yt-dlp 新版 JavaScript 运行时，用于求解部分站点（如 YouTube）的播放签名，提升解析与下载成功率；已随应用内置。

界面与交互参考 Desktop Downloader：解析首页、下载管理、下载历史、设置四个页面，并新增第五个页面「网页嗅探」——内置浏览窗口打开任意网页，自动捕获浏览器实际请求的未加密媒体地址（HLS / DASH / 视频直链），用于 yt-dlp 尚未覆盖的站点。支持深色 / 浅色 / 跟随系统主题。界面采用自绘无边框标题栏与「墨与烬」视觉体系（墨黑框架 + 暖纸或暖墨画布 + 朱砂橙强调色，Bahnschrift 展示字体 + 细点阵背景），应用图标为墨黑圆角底 + 取景框四角 + 朱砂播放三角 + 金色星点。

> **合规声明**：本工具仅用于下载你自己拥有版权、已获得明确授权，或本身可合法公开保存的内容。它不包含任何 DRM 破解、签名绕过或平台反爬能力，也不针对任何特定商业平台做适配。yt-dlp / FFmpeg 仅作为通用后端调用，本项目不为其添加任何站点专用的解析或绕过逻辑，也不提供付费内容绕过。请遵守目标站点服务条款与当地法律。

## 功能一览

| 模块 | 能力 |
| --- | --- |
| 首页解析 | 粘贴链接一键解析；展示封面、标题、上传者、时长、站点；清晰度卡片（分辨率、编码、是否需合并、预估体积）；「视频 / 仅音频」切换；MP4 / MKV 容器；字幕语言与嵌入字幕、嵌入封面、嵌入元数据；自定义保存目录与文件名；多 P / 播放列表勾选（默认只勾第 1 个） |
| 音频提取 | MP3 320K、M4A 256K、FLAC、WAV（由 FFmpeg 转码） |
| 下载管理 | 多任务并发队列；实时进度、速度、剩余时间、阶段；暂停 / 继续 / 取消 / 重试 / 移除；打开文件与所在目录；全部暂停 / 全部继续 / 清除已完成；搜索与状态筛选；所有状态栏均显示视频缩略图（下载中优先站点封面，完成后可用 FFmpeg 截帧）；右键条目可复制视频链接 / 媒体直链 / 缩略图链接、打开链接或文件；已完成但本地文件被删除的条目自动置灰并标注「文件已删除」 |
| 下载历史 | 自动保存已完成记录（上限 500 条）；搜索、按站点筛选；缩略图展示与右键复制链接；本地文件被删除后条目置灰并标注；重新下载（沿用当时的请求参数）、打开文件 / 目录、删除单条、清空；导出 CSV（带 BOM，Excel 可直接打开）/ JSON |
| 剪贴板监控 | 打开窗口时自动识别剪贴板里的链接，在底部提示条一键解析（可在设置关闭） |
| 工具管理 | 自动检测 yt-dlp / FFmpeg / Deno（自定义路径 → 应用数据目录 → 应用内置 → 项目内置 → 系统 PATH）；支持路径测试与 yt-dlp 一键安装 / 更新（官方 release 下载到应用数据目录）；支持 yt-dlp 第三方提取器插件目录 |
| 网络与 Cookie | 代理（HTTP / SOCKS5）、Cookie 文件（Netscape 格式）或读取浏览器 Cookie（Edge / Chrome / Firefox / Brave 等），可对单条任务覆盖；新版 Edge / Chrome 启用了应用绑定加密（`v20`）且浏览器正在运行占用 Cookie 数据库、外部无法解密时，推荐安装一次 **Cookie 桥接扩展**（通过本机 127.0.0.1 把已登录浏览器自己的 `chrome.cookies` 明文同步给 OmniGrab，无需关闭浏览器/重新登录，适用于任意 Chromium 版本）；也可使用**专用登录窗口**（独立 profile，可见窗口不带调试端口避免 Google 登录拦截）；旧版浏览器自动读取（句柄复制 / 临时无界面实例）保留为兜底；未指定配置名时自动识别最近使用的配置；支持全局与单条任务的 Referer / User-Agent 覆盖（内置下载器与 yt-dlp 共用） |
| 直链与批量 | 弹窗中手动选择类型：HTTP 直链（原生多线程分片下载）、HLS (m3u8)、DASH (mpd)、yt-dlp 站点 / 通用；支持一次粘贴多个链接或指定 `urls.txt`（yt-dlp `-a`）批量添加 |
| 网页嗅探 | 内置浏览窗口（独立持久会话）+ 网络请求监听：自动抓取页面实际加载的 `.m3u8` / `.mpd` / `.mp4` / `.webm` / `.flv` / 音频直链以及按 `Content-Type` 识别的无扩展名媒体流；列表实时展示类型、大小、来源页面与 Referer，自动带上当前页面的 Referer / User-Agent / Cookie 交给内置 HTTP / HLS / DASH 下载器；在页面内跳转到其他网页或单页应用切换路由时自动清空上一页面的条目与在途响应，列表只显示当前页面的嗅探结果（仅 `#hash` 变化不清空）；支持按类型筛选、单条或勾选批量下载、复制链接、移除 / 清空 |
| 其他 | 全局限速、失败自动重试、超时设置、完成 / 失败系统通知、运行日志、深浅色主题、设置项搜索 |

## 快速开始

```bash
npm install
npm start
```

本工作区环境中存在 `ELECTRON_RUN_AS_NODE=1`，会让 Electron 以普通 Node 方式启动。可直接双击运行 `run.bat`，或在终端中手动清除该变量：

```bash
env -u ELECTRON_RUN_AS_NODE npm start
```

`bin/` 已内置 yt-dlp、FFmpeg / FFprobe、Deno，直接运行即可，无需另外安装工具；也可以在「设置 → 下载工具」中改用系统或其他路径。缺少 yt-dlp 时首页会显示提示横幅，可点击「一键安装」。

### 免安装便携版（拷贝即用）

```bash
npm run build:portable   # 生成 dist/OmniGrab-<版本>-win-x64/ 与同名 zip
```

打包产物是完全自包含的 Windows x64 文件夹：内置 Electron 运行时、`app.asar`（全部业务代码与 Node 依赖），以及 `resources/bin/` 下的 yt-dlp（独立版，自带 Python）、FFmpeg / FFprobe、Deno。把整个文件夹（或 zip）拷贝给他人，解压后双击 `OmniGrab.exe` 即可直接运行，对方无需安装 Node.js、Python、FFmpeg 或任何运行库。文件夹根目录附带 `使用说明.txt`。

- 首次打包（或 `bin/` 缺少文件）时，`scripts/prepare-tools.js` 会自动从官方源补齐依赖：yt-dlp（GitHub Release）、Deno（GitHub Release）、FFmpeg（优先 BtbN 共享构建，GitHub 不可用时回退到 npm registry 上的静态构建）。
- 目录内 `bin/` 已存在对应文件时不会重复下载；也可用环境变量 `DENO_SRC`、`OMNIGRAB_FFMPEG_DIR` 指定本地文件 / 目录直接复制。
- `npm run build:portable -- --no-zip` 可跳过分卷压缩；`npm run build:nsis` 可生成传统安装包（需要本机可访问 electron-builder 的 NSIS 下载源）。
- 当前打包目标为 Windows x64，未配置代码签名证书；首次运行可能触发 SmartScreen 提示，属正常现象。
- 打包产物不携带个人数据：设置、历史、日志与嗅探登录态默认保存在 `%APPDATA%\OmniGrab`（与同机开发版/安装版共用），所以同一台机器运行便携版会看到已有历史，而拷贝到别人电脑上是全新状态。若想让数据跟随文件夹移动，可在 `OmniGrab.exe` 同目录新建名为 `data` 的文件夹后再启动（便携数据模式，数据改存到 `<文件夹>/data`）；把含个人数据的文件夹交给别人前请先删除该 `data` 文件夹。

### 更新内置工具与一键发版

```bash
npm run update:tools                    # 检查 bin/ 工具是否落后于官方最新版，只更新有变化的（加 -- --check 仅检查）
npm run release                         # 默认流程：更新工具 → 升 patch 版本 → 打包 → 提交推送 → 发布 GitHub Release
npm run release -- --bump minor         # 功能更新时升 minor（支持 patch / minor / major）
npm run release -- --version 2.5.0      # 指定新版本号
npm run release -- --skip-tools         # 跳过工具更新，只升版本打包
npm run release -- --no-bump            # 版本号不变，重新打当前版本
npm run release -- --no-publish         # 只本地打包：不提交/推送 Git，也不上传 GitHub Release
npm run release -- --publish-only       # 不重新打包：提交版本号、推送并把现有 zip 上传到 GitHub Release（上传失败后重试）
npm run release -- --notes "更新说明"    # 附加到 GitHub Release 说明顶部（后面自动追加变更列表）
npm run release -- --check-tools        # 只检查工具是否有新版，不打包
```

- 工具版本来源：yt-dlp 取 GitHub Release 最新稳定版（用 `SHA2-256SUMS` 校验）；Deno 取 GitHub Release 最新稳定版（优先 `dl.deno.land` 官方镜像，用 `.sha256sum` 校验）；FFmpeg / FFprobe 取 npm `@seankit/ffmpeg-win32-x64` / `@seankit/ffprobe-win32-x64` 最新版（校验 npm integrity）。
- 只下载并替换版本有变化的工具；检查最新版本失败（如断网）会保留现有内置版本并给出警告，下载/校验/替换失败则直接报错退出。
- 发版脚本会同步更新 `package.json`、`package-lock.json`、`renderer/app.js`、`renderer/index.html` 中的版本号；打包失败会自动回滚版本号文件（已更新的工具保留在 `bin/`）。打包成功后额外生成 `dist/OmniGrab-<版本>-win-x64.zip.sha256`。
- **GitHub Release 发布（默认开启）**：
  - 开始前要求工作区干净（代码改动需先 `git add -A && git commit -m "..." && git push`），避免把未提交的代码发布出去；仅允许脚本随后修改的版本号文件。
  - 打包完成后自动提交版本号改动 `chore(release): vX.Y.Z`，推送当前分支到 `origin`，再创建 GitHub Release（标签 `vX.Y.Z`、标题 `OmniGrab vX.Y.Z`）并上传 `OmniGrab-<版本>-win-x64.zip` 与 `.sha256` 附件；已存在的 Release 会复用并替换同名附件，说明中自动附加变更列表。
  - 仓库地址取自 `git remote origin`（支持 https/ssh；可用环境变量 `GITHUB_REPOSITORY=owner/repo` 覆盖）。凭据优先读取环境变量 `GITHUB_TOKEN` / `GH_TOKEN`（需对仓库有 Contents 读写权限），其次使用本机 Git 凭据管理器。
  - 提交/推送或上传失败时源码与打包产物都会保留，修复后可执行 `npm run release -- --publish-only` 直接重试发布/上传，无需重新打包。
  - 加 `--no-publish` 或 `--no-zip` 时只做本地打包，不改动 Git、不上传 Release。
- `dist/` 中旧版本产物不会自动删除，可按需手动清理。

## 使用流程

1. **解析**：在首页粘贴视频页面链接（或点击「粘贴」/ 底部剪贴板提示条），点击「解析视频」。
2. **选择**：在结果卡片中选择清晰度（推荐项带「推荐」徽章，4K / 2K 带对应徽章），或切换到「仅音频」选择格式；按需调整容器、字幕、嵌入选项、保存目录与文件名。
3. **下载**：点击「开始下载」，任务进入「下载管理」，可暂停后从断点继续。
4. **历史**：已完成的下载会出现在「下载历史」，可重新下载、打开文件或导出。

> 解析阶段会在本机调用 yt-dlp，需要能访问目标站点；访问受限站点时请先在「设置 → 网络与 Cookie」配置代理。

## 站点与清晰度说明

- 支持范围取决于 yt-dlp 的站点支持列表（`yt-dlp --list-extractors` 可查看全部）。未专门适配的网站，yt-dlp 的通用提取器也会尝试识别页面中的媒体资源。
- 部分清晰度（如 1080P 以上、会员画质）以及 YouTube 等站点需要登录：在「设置 → 网络与 Cookie」选择 Cookie 文件或从浏览器读取 Cookie；新版浏览器运行中无法读取时，可安装一次 Cookie 桥接扩展从已登录浏览器直接同步，或使用专用登录窗口登录一次后自动复用；Cookie 仅用于你自己的合法登录会话。
- 1080P 及以上的分离音视频会由 FFmpeg 自动合并为 MP4 / MKV；「预估体积」为视频流 + 最佳音轨的估算值（部分站点不提供精确大小，会显示「约」或「体积未知」）。
- 直播、DRM 加密内容、付费墙内容不在支持范围内。

## 工具管理

「设置 → 下载工具」展示每个工具的检测结果（来源、版本、路径）：

- **yt-dlp**：检测顺序为 自定义路径 → 应用数据目录 `bin/` → 应用内置 `resources/bin` → 项目内置 `bin/` → 系统 PATH。点击「一键安装 / 更新」会从 yt-dlp 官方 GitHub Release 下载对应平台二进制到应用数据目录，不修改系统 PATH 与项目文件；下载过程显示进度。
- **FFmpeg**：可填写可执行文件或所在目录；用于合并、转码、嵌入字幕/封面/元数据。
- **Deno**：检测顺序为 自定义路径 → 应用数据目录 `bin/` → 应用内置 `resources/bin` → 项目内置 `bin/` → 系统 PATH；检测到后，解析与下载时会向 yt-dlp 传入 `--js-runtimes deno:<Deno 路径>` 显式启用（yt-dlp 2025.11.12 及以上支持），不依赖系统 PATH。

修改路径后点击「检测」可立即测试是否可用，保存设置后生效。

## 下载与暂停机制

- **yt-dlp 任务**：解析与下载使用 `--ignore-config --dump-single-json` / `--progress-template` / `--print after_move:filepath` 等参数，从输出中读取真实进度与最终文件路径。Windows 下暂停通过结束整个进程树（含 FFmpeg 子进程）实现，已下载的 `.part` 文件保留在原目录，继续时重新派发任务并依赖 `--continue` 断点续传。
- **原生 HTTP / HLS / DASH 任务**：沿用内置下载器（HTTP 多线程分片、HLS / DASH 分片合并调用 FFmpeg），可在「直链与批量」弹窗中手动选择类型。

## 网络与 Cookie

- **代理**：`http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`。原生下载走 undici 全局 Dispatcher，yt-dlp 追加 `--proxy`。留空不使用代理，保存后对新任务生效。yt-dlp 任务经代理下载时若与视频 CDN 的连接被中断（如哔哩哔哩 PCDN 节点返回 SSL/TLS EOF），会自动改为直连并重新计次重试：切换过程只在日志记录「自动改为直连重试」，不会在任务卡片上显示「第 N/M 次失败」，并会记住该站点在当前代理设置下优先直连，后续同站任务直接直连；修改代理设置后记忆清空。
- **Cookie**：
  - 不使用（默认）
  - Cookie 文件：Netscape 格式 `cookies.txt`，传给 `--cookies`
  - 从浏览器自动读取：选择浏览器与配置名称，传给 `--cookies-from-browser`
- 单条任务可在首页「Cookie」下拉中覆盖全局设置。
- **Cookie 桥接扩展（推荐主路径：直接读取正在运行、已登录的日常浏览器）**：
  - 为什么需要：Chrome / Edge 127+ 启用应用绑定加密（Cookie 以 `v20` 开头，密钥绑定浏览器进程身份），新版 Edge 运行期间还会独占锁定 `Network/Cookies` 数据库，外部程序即使复制数据库也解不开 `v20` 密文；因此“从磁盘硬读运行中浏览器 Cookie”在任何版本上都不可能 100% 稳定。而 B 站公开视频本身无需 Cookie 即可解析，YouTube 等在数据中心/代理 IP 下会返回 `Sign in to confirm you're not a bot`，必须携带真实登录 Cookie 才能通过。
  - 怎么做：在「设置 → 网络与 Cookie → Cookie 桥接扩展」点击「复制安装步骤」或「打开扩展文件夹」，在已登录目标网站的 Edge（`edge://extensions`）或 Chrome（`chrome://extensions`）中开启开发人员模式并「加载解压缩的扩展」，选择 OmniGrab 自动生成的文件夹（默认 `%APPDATA%\OmniGrab\cookie-bridge-extension` 或便携 `data\cookie-bridge-extension`）。**只需安装一次**。
  - 工作原理：扩展使用浏览器自身的 `chrome.cookies.getAll`（浏览器已授权的官方接口，包含 HttpOnly，由浏览器自己解密），在安装、浏览器启动、Cookie 变化及每 20 分钟通过本机 `127.0.0.1:47831-47835`（随机令牌校验）把 Cookie 同步给 OmniGrab，OmniGrab 保存快照并生成临时 `cookies.txt` 交给 yt-dlp。**不需要关闭浏览器、不需要重新登录、不受浏览器版本与 `v20` 应用绑定加密影响**，适用于 Edge / Chrome / Brave / Chromium / Opera / Vivaldi 等任意 Chromium 版本。Cookie 只在本机回环传输，不上传网络。
  - 安装后扩展会自动同步（也可点击工具栏的 OmniGrab Cookie Bridge 图标查看状态或点「立即同步」）；OmniGrab 的设置页会显示各浏览器最近同步时间与条数。同步过的快照优先于其他 Cookie 来源（文件生成后立即删除）。
  - 若配置文件切换为其他浏览器，也会自动回退使用最近的 Chromium 系桥接快照。
- **OmniGrab 专用登录窗口（无扩展时的稳定备选）**：
  - 解析或下载阶段遇到需要登录且无法读取有效 Cookie 时，弹窗可直接选择「打开专用登录窗口」。会打开一个独立的 Edge / Chrome 窗口（独立 profile `login-browser/`，不读取也不修改日常浏览器）；在该窗口登录目标站点后**关闭整个窗口**，OmniGrab 会用同一 profile 的无界面实例读取 Cookie（浏览器自身解密，写入临时 `cookies.txt` 给 yt-dlp，用完即删）并自动重新解析 / 重试下载。
  - **可见登录窗口故意不启用任何远程调试端口或自动化开关**（此前带 `--remote-debugging-port` 会被 Google 登录页判定为「此浏览器或应用可能不安全」而拒绝登录）；登录完成后才由无界面实例经 DevTools 协议读取 Cookie，避免触发登录拦截。
  - 之后解析与下载会优先复用该专用登录 Cookie（内存缓存 30 分钟，持久登录态保存在专用 profile 中）。窗口关闭后若尚未识别到站点登录 Cookie，会再次询问是否重新打开登录。
  - 等待登录期间取消 / 暂停任务会立即中断等待，不会继续下载；退出应用时会关闭残留的登录窗口。
- 兼容兜底（未安装桥接扩展且未使用专用登录时）：
  - 浏览器运行时（Edge / Chrome / Brave / Chromium / Vivaldi）会独占锁定 Cookie 数据库：旧版（未启用应用绑定加密）浏览器通过内核句柄复制（`NtQuerySystemInformation` → `DuplicateHandle` → `ReadFile`，普通用户权限）读取被占用的 `Cookies`，连同 `Local State` 写入临时 profile 交给 yt-dlp，解析/下载结束后立即删除（启动时清理异常退出遗留超过 1 小时的临时副本）。
  - 新版 Chrome（`v20` 应用绑定加密）：把 `Cookies` 与 `Local State` 复制到临时目录，用同一浏览器可执行文件以无界面模式（`--headless=new` + 临时 `--user-data-dir`）启动临时实例，通过 DevTools 协议 `Storage.getCookies` 读取明文 Cookie。
  - 新版 Edge：Edge 会把复制到其他配置目录的 `v20` 认证 Cookie 丢弃，因此仅在 Edge 未运行时尝试以真实配置目录启动临时无界面实例并加载导出扩展；失败进入 60 秒冷却并回退到桥接扩展 / 专用登录提示，不再反复卡住。临时目录结束后删除（启动清理会回收 `omnigrab-cdp-*` / `omnigrab-edge-*` / `omnigrab-ck-*`）。
  - 配置名称留空时自动读取 `Local State` 的 `last_used` 配置，其次选择 Cookies 最近更新的配置，避免多配置环境读错 `Default`。
  - 若读到的是旧 Cookie 或访客 Cookie（未在对应站点登录），仍会提示需要登录并引导使用 Cookie 桥接扩展或专用登录窗口；也可改用浏览器插件导出的 `cookies.txt`（「设置 → 网络与 Cookie → Cookie 文件」）。
  - 以上方式均不修改用户正常浏览器的配置与登录态，也不会向浏览器进程注入代码。

## 扩展支持：yt-dlp 未覆盖的站点

遇到 yt-dlp 报 `Unsupported URL` 或解析失败时，按以下顺序尝试：

1. **更新 yt-dlp**：站点改版常导致旧版本失效，在「设置 → 下载工具」点击「一键安装 / 更新」。
2. **补全登录态与请求头**：在「设置 → 网络与 Cookie」配置代理、Cookie，以及可选的 Referer / User-Agent（用于防盗链校验）。解析结果卡片的「附加选项」和「直链与批量添加」弹窗中都可以为单条任务单独填写 Referer / User-Agent，留空则跟随全局设置。自定义请求头只作用于下载任务，不会附加到首页的页面解析请求上，避免干扰站点解析。
3. **使用 yt-dlp 插件**：「设置 → 下载工具 → yt-dlp 插件目录」默认指向应用数据目录下的 `yt-dlp-plugins`，点击「打开目录」后按如下结构放置第三方提取器插件（也可直接放入 `.zip` / `.whl` 插件包）：

   ```text
   yt-dlp-plugins/
     └─ 插件名/
          └─ yt_dlp_plugins/
               └─ extractor/
                    └─ xxx.py
   ```

   最小示例（`xxx.py`，类名以 `IE` 结尾并列入 `__all__`）：

   ```python
   from yt_dlp.extractor.common import InfoExtractor

   class ExampleIE(InfoExtractor):
       _VALID_URL = r'https?://example\.com/video/(?P<id>\d+)'

       def _real_extract(self, url):
           vid = self._match_id(url)
           return {'id': vid, 'title': '示例视频', 'url': 'https://example.com/media.mp4', 'ext': 'mp4'}

   __all__ = ['ExampleIE']
   ```

   放好后点击「保存设置」即可在解析与下载时自动加载（通过 `--plugin-dirs` 传入，保留 yt-dlp 默认目录）。插件是社区 / 个人编写的代码，请只使用可信来源。
4. **使用内置网页嗅探**（推荐，无需开发者工具或第三方扩展）：进入「网页嗅探」页面，输入网址并点击「打开嗅探浏览器」。在打开的嗅探窗口里像平常一样浏览并点击播放，主窗口的嗅探列表会实时出现捕获到的媒体地址、类型与参考大小；勾选需要的条目点击「下载」或「下载所选」即可。详见下一节。

   仍然保留手动方式：在浏览器开发者工具「网络」面板（或猫抓、Video DownloadHelper 等扩展）复制 `.m3u8` / `.mpd` / `.mp4` 地址，在首页底部「直链与批量添加」中粘贴并配上 Referer / Cookie 下载。

> 以上方案均不涉及 DRM 解密：Widevine 等加密流、付费墙内容无法也不应通过本工具下载。

## 网页嗅探浏览器

内置嗅探窗口本质上是一个带地址栏的小型 Chromium 浏览窗口，但它使用独立持久化会话（`persist:sniffer`），不会读取或影响你日常浏览器的数据；在窗口里登录一次后，登录态会保留到下次使用。

**工作方式**

- 通过 Electron `session.webRequest` 监听嗅探会话里的网络请求，筛选出浏览器实际加载的未加密媒体：
  - 清单：`.m3u8`（HLS）、`.mpd`（DASH），以及响应头为 `mpegurl` / `dash+xml` 的无扩展名地址；
  - 视频 / 音频文件：`.mp4` `.m4v` `.webm` `.mkv` `.mov` `.flv` `.avi` 等，以及响应头为 `video/*` 的无扩展名地址；
  - 直接由媒体元素播放、响应头为 `audio/*` 的音频流；
  - `.ts`、`.m4s`、`aac` 等分片不会单独列出，避免列表刷屏（HLS / DASH 下载时会自动拉取全部分片）。
- 每条记录会保存捕获时的来源页面、Referer、User-Agent 以及该 URL 对应的 Cookie（下载时再从会话里取一次最新值），加入下载队列时一并传给内置下载器：HTTP / HLS / DASH 下载器作为请求头发送，yt-dlp 任务通过 `--add-headers` 传递 Cookie。
- 主窗口的嗅探列表上方会显示当前页面的主视频标题；所有嗅探下载统一以该标题命名文件（不再使用 URL 文件名或 `(HLS)` / `(DASH)` 后缀），同一页面下载多个视频时依次追加 ` (2)`、` (3)`… 后缀；目标目录已有同名文件或任务时同样自动跳号，避免覆盖。主标题按 JSON-LD（`VideoObject` 等）→ `og:title` / `twitter:title` 等元信息 → 主内容区 DOM（视频详情区标题如 `#videodetails` 内的标题标签、`h1`、播放器标题类名）→ 兜底 DOM → 清洗后的 `document.title` 的顺序提取；侧栏 / 推荐 / 评论区域以及指向其他视频（链接中的 `viewkey` / `v` 等标识与当前页不同）的候选会被排除，避免把相关推荐当成当前视频标题。自动剥离“_哔哩哔哩_bilibili”“- YouTube”等站点后缀，并过滤纯站点名（如“抖音”“91porn”）、站点口号与“加载中”等占位词；页面异步渲染标题时会在加载完成后补抓。
- 嗅探窗口支持后退 / 前进 / 刷新（也可用 `Alt+←` / `Alt+→` / `F5`，`Ctrl+L` 聚焦地址栏）；页面内的弹窗链接会在同一窗口打开。工具栏右侧实时显示已捕获条数，点击即可回到主窗口的「网页嗅探」页面。
- 嗅探列表只保存在内存中，重启应用后清空；页面内跳转到新地址或单页应用切换路由时会自动清空上一页的条目，只保留当前页面捕获的结果；下载完成的任务照常进入「下载历史」，历史记录中保留了当时嗅探带入的 Cookie，可直接「重新下载」。

**注意事项**

- 只对**未加密**媒体有效：Widevine / PlayReady 等 DRM 加密流、仅通过自定义加密协议传输的分片无法下载（也不会去破解）。
- 需要页面真正请求到可下载的媒体地址：如果某个站点把视频放在加密的 `blob:` 流里且不暴露清单地址，嗅探列表不会出现可用条目。
- 嗅探窗口内不会触发 Electron 的自动文件下载，避免误点到下载链接时在后台偷偷保存文件。
- 嗅探窗口不保证与所有站点完全兼容（例如某些依赖特殊浏览器权限的页面）；遇到加载失败时，可尝试在嗅探窗口内重新登录或检查代理设置。嗅探窗口同样遵循「设置 → 网络与 Cookie」中的代理地址（保存设置后对新请求生效），留空时跟随系统代理。

## 数据存储

应用数据默认位于 `%APPDATA%\OmniGrab\`（即 `C:/Users/<用户名>/AppData/Roaming/OmniGrab/`，首次启动新版时会自动从旧版的 `stream-saver` 目录迁移设置、任务、历史、日志、插件与已安装工具）。便携版默认也使用该目录；若 `OmniGrab.exe` 同目录存在名为 `data` 的文件夹，则启动时改用 `<文件夹>/data` 作为数据目录（便携数据模式，数据随文件夹移动）。

```text
settings.json     应用设置
tasks.json        任务队列（上限 300，优先保留进行中/等待中的任务；重启后未完成任务回到等待状态）
history.json      下载历史（上限 500 条）
bin/              一键安装的 yt-dlp
yt-dlp-plugins/   默认的 yt-dlp 插件目录（可在设置中修改或清空）
logs/             运行日志 omnigrab-YYYY-MM-DD.log（单文件上限 2 MB，超出轮转为 .log.1；保留 14 天）
Partitions/sniffer/  网页嗅探窗口的独立会话数据（Cookie、缓存与登录态）
login-browser/     OmniGrab 专用登录窗口的独立浏览器 profile（登录 Cookie 与站点登录态，不影响日常浏览器）
cookie-bridge/     Cookie 桥接扩展同步的 Cookie 快照（snapshots/<浏览器>.json）与本地校验令牌（不随压缩包分发）
cookie-bridge-extension/  自动生成的 Cookie 桥接扩展文件（加载到日常 Edge / Chrome 中使用）
```

界面上的 Toast 只是临时提示，完整错误原因以日志为准；也可在首页或设置页点击「查看运行日志」。

## 已知限制

- 不支持 DRM 加密内容、付费墙内容与直播下载。
- 网页解析完全依赖 yt-dlp，目标站点改版后可能需要更新 yt-dlp（设置页可一键更新）。
- 网页嗅探只能捕获浏览器实际请求的未加密媒体地址：DRM（Widevine 等）加密流、使用自定义加密协议或仅暴露 `blob:` 地址且无清单的站点无法处理；嗅探列表仅保存在内存中，重启后清空。
- Windows 下暂停为终止进程后断点续传，进度可能回退到最近一次写入的分片；不支持暂停的站点（如部分直播 / 单段流）会退化为重新下载。
- HLS / DASH 原生下载器覆盖常见静态播放列表；复杂多 Period 动态 MPD 可能不支持；单个播放列表超过 20 万条分片会被拒绝解析。
- 剪贴板监控仅在窗口聚焦时工作，且只识别「整段文本就是一个链接」的情况。
- 资源边界：任务列表保留最近 300 条（进行中/等待中的任务不会被裁剪）；日志单文件超过 2 MB 自动轮转并只保留 14 天；超大文本响应、错误原文与任务报错均有限长截断，避免内存与磁盘无限增长。

## 测试与打包

```bash
npm test                  # 嗅探命名 / 跳转刷新回归测试 + 页面标题提取测试 + 工具 / 缩略图与缺失检测单元测试 + Cookie 回退（含应用绑定加密识别 / Netscape 导出）测试 + 句柄读取与配置识别单元测试 + Cookie 桥接扩展服务/快照测试 + 下载阶段登录弹窗测试 + 专用登录窗口（无调试端口参数 / Cookie 识别与导出 / 进程关闭检测）测试 + yt-dlp 健壮性测试（中文 UTF-8 / 代理回退直连）+ 本地冒烟测试（HTTP / HLS / DASH / yt-dlp / 批量 / 自定义请求头 / Cookie 传递 / 插件目录 + 历史记录 + 缩略图缓存）
node test/smoke-test.js
npm run make:icon         # 重新生成 build/icon.png 与 build/icon.ico（256px 为 PNG 帧，更小尺寸为 BMP 帧，确保 exe 与窗口图标被 Windows 正确识别；纯 Node 实现，无额外依赖）
npm run prepare:tools     # 单独准备 / 校验 bin/ 下的 yt-dlp、Deno、FFmpeg、FFprobe
npm run update:tools      # 检查并更新 bin/ 内置工具到最新版（-- --check 仅检查）
npm run build:portable    # 生成免安装便携目录 dist/OmniGrab-<版本>-win-x64/ 与同名 zip
npm run release           # 一键发版：更新工具 → 升版本号 → 便携打包 + zip + SHA256 → 提交推送 → 发布 GitHub Release
npm run build:nsis        # 可选：生成 Windows NSIS 安装包
```

冒烟测试优先使用 PATH 中的 `ffmpeg` / `ffprobe`；yt-dlp 使用项目内置的 `bin/yt-dlp.exe`。便携版打包脚本见 `scripts/build-portable.js`，依赖准备与校验见 `scripts/prepare-tools.js`，工具更新见 `scripts/update-tools.js`，一键发版见 `scripts/release.js`，GitHub Release 发布见 `scripts/github-release.js`。

## 目录结构

```text
main.js                        Electron 主进程、IPC、剪贴板监控、通知
preload.js                     渲染进程安全桥接（contextBridge）
renderer/                      主界面（index.html / styles.css / app.js）与嗅探窗口工具栏（sniffer.html / sniffer.css / sniffer.js）
src/sniffer.js                 网页嗅探：独立会话、内嵌浏览视图、网络请求抓取、Cookie/Referer 收集与任务生成
src/core/page-title.js         嗅探页面主视频标题提取：页面内注入脚本 + 候选项清洗 / 站点后缀剥离 / 站点名过滤
src/core/manager.js            任务队列、调度、暂停/继续、历史写入
src/core/media-store.js        缩略图缓存（下载目录/.omnigrab/thumbs，Windows 隐藏属性）、文件缺失检测
src/core/ytdlp.js              yt-dlp 参数封装、解析输出归一化、预设与体积估算
src/core/tools.js              工具检测（yt-dlp / ffmpeg / deno）与 yt-dlp 安装
src/core/errors.js             yt-dlp 错误 → 中文友好提示
src/core/browser.js            浏览器进程识别与经确认后的关闭（释放被占用的 Cookie 数据库）
src/core/locked-cookie.js      句柄复制读取运行中浏览器被锁定的 Cookies 数据库（koffi FFI，无需关闭浏览器）
src/core/browser-cookies.js    浏览器 Cookie 来源调度（Cookie 桥接快照优先；专用登录窗口次之；应用绑定加密下 Chrome 临时实例 + DevTools；Edge 导出扩展兜底）
src/core/cookie-common.js       Cookie 公共工具：浏览器可执行文件定位、DevTools 连接、Cookie 列表转 Netscape 并写临时文件
src/core/cookie-bridge.js       Cookie 桥接扩展：本机 HTTP 同步服务（令牌校验）、快照存储、扩展文件生成与 cookies.txt 转换
src/core/login-browser.js       OmniGrab 专用登录窗口：独立 profile 可见浏览器（无调试端口）、关闭后经无界面实例读取 Cookie 并缓存
src/core/store.js              配置、任务、历史持久化
src/core/net.js                原生下载网络层（限速 / 续传）
src/core/downloaders/          HTTP / HLS / DASH / yt-dlp 下载器
src/core/logger.js             运行日志
scripts/prepare-tools.js       便携版依赖准备：把 yt-dlp / Deno / FFmpeg / ffprobe 放入 bin/
scripts/update-tools.js        检查并更新 bin/ 内置工具到官方最新版（带哈希/完整性校验）
scripts/build-portable.js      便携版打包：electron-builder dir → 重命名 → 使用说明 → zip
scripts/release.js             一键发版：更新工具 → 升版本号 → 打包 → 生成 SHA256 → 提交推送 → 发布 GitHub Release
scripts/github-release.js      GitHub Release 辅助：仓库/凭据解析、创建或复用 Release、流式上传附件
scripts/make-icon.js           生成应用图标（PNG / ICO）
build/icon.png|icon.ico|icon.svg  应用图标（源文件与矢量版）
test/smoke-test.js             本地冒烟测试
test/page-title.test.js        页面主标题提取单元测试
test/cookie-fallback.test.js   浏览器 Cookie 被占用时的识别、跳过 Cookie 参数与关闭浏览器辅助测试
test/locked-cookie.test.js     句柄复制读取被占用 Cookie 数据库的路径与布局单元测试
test/cookie-bridge.test.js     Cookie 桥接扩展：令牌校验、同步接口、快照、Netscape 转换与来源优先级测试
test/cookie-download-prompt.test.js 下载阶段需要登录 Cookie 时弹窗、等待登录后带 Cookie 重试与取消竞态测试
test/login-browser.test.js     专用登录窗口参数（不含远程调试）、Cookie 识别、独立 profile 写入/导出与窗口关闭检测测试
test/ytdlp-robustness.test.js  yt-dlp 中文标题 UTF-8 与代理失败自动直连（不报中间错误、同站点记忆直连）测试
bin/yt-dlp.exe                 内置 yt-dlp（独立版）
bin/deno.exe                   内置 Deno
bin/ffmpeg.exe / ffprobe.exe   内置 FFmpeg / FFprobe
dist/                          打包输出（已加入 .gitignore）
```
