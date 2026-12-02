# 多引擎终端（claude-gui）

本地桌面端，一个服务、一个端口，同时驱动 **Claude Code** 和 **Codex** 两个 CLI；会话各存各的，界面完全共用。把 CLI 变成可点击、可续聊、有历史的聊天页。
**零依赖**：只用已装好的 Node（>= 18），不装任何 npm 包。

## 启动

```powershell
# 方式一：浏览器
D:\tools\claude-gui\start.cmd

# 方式二：独立窗口（无地址栏，像桌面 App）
D:\tools\claude-gui\start-desktop.cmd
```

然后打开 <http://127.0.0.1:7788>。

**在任意目录直接唤起（推荐）**：`D:\tools\claude-gui\bin` 已加入用户 PATH，新开一个终端后：

```powershell
cd D:\flowlong
ccg                  # 没启动就自动拉起服务，用 Edge 独立窗口打开并定位到这个目录
ccg D:\zs\oa         # 指定目录
ccg --bg             # 只确保服务在跑，不开窗口
```

它会带着 `?cwd=` 打开页面：如果这个目录有历史会话就自动打开最近那条，没有就准备好让你直接开始聊。

手动启动也行：

```powershell
cd D:\tools\claude-gui
node server.mjs            # 默认 7788 端口
$env:PORT=8899; node server.mjs
```

### Linux（Rocky / RHEL / Ubuntu）

整套代码是跨平台的，Linux 上用同一套文件，只有三个地方会换成系统自带的工具：选文件夹用 `zenity`、图片 OCR 用 `tesseract`、云隧道下载 linux 版二进制。

```bash
# 1) Node 18+（Rocky 9 默认只有 16）
sudo dnf module install nodejs:20/common -y

# 2) claude CLI（没装的话）
sudo npm i -g @anthropic-ai/claude-code
which claude            # 找不到就 export CLAUDE_BIN=/path/to/claude

# 3) 可选：备份用 zip、选目录用 zenity、图片 OCR 用 tesseract
sudo dnf install -y zip unzip zenity tesseract tesseract-langpack-chi_sim

# 4) 启动
cd claude-gui
./start.sh                       # 前台跑，Ctrl+C 停
PORT=8899 ./start.sh             # 换端口
sh start.sh                      # 没执行权限时这样跑（或先 chmod +x start.sh）
```

常驻（开机自启、崩了自动重启）：

```bash
./install-service.sh             # 装成 systemd 用户服务并立刻启动
sudo loginctl enable-linger "$USER"   # 不登录也跑
journalctl --user -u claude-gui -f    # 看日志
./install-service.sh --remove    # 卸载
```

在任意目录唤起（等价于 Windows 的 `ccg`）：

```bash
sudo ln -s "$PWD/bin/ccg" /usr/local/bin/ccg
cd ~/proj && ccg                 # 没启动就拉起服务，用浏览器打开并定位到这个目录
ccg --bg                         # 只确保服务在跑
```

**Linux 上和 Windows 的差别**

| 功能 | Windows | Linux |
| --- | --- | --- |
| 选工作目录 | PowerShell 文件夹对话框 | `zenity` / `kdialog`；都没有就提示手输路径 |
| 图片 OCR | 系统自带 OCR 引擎 | `tesseract -l chi_sim+eng`（没装会提示装法） |
| 备份包 | `.zip`（bsdtar） | 有 `zip` 就 `.zip`，没有就 `.tar.gz`；还原两种都认 |
| 公网隧道 | 自动下 `cloudflared.exe` | 自动下 `cloudflared-linux-amd64`（arm64 自动换）并 `chmod +x` |
| 放行防火墙 | 弹 UAC 加 `netsh` 规则 | 只给出 `firewall-cmd` / `ufw` 命令，自己 sudo 执行 |
| 「在文件夹中显示」 | 资源管理器定位 | `xdg-open` 打开所在目录（无图形界面时直接提示） |
| 文件树双击预览 | 客户端拼 `\` | 绝对路径由服务端返回，`~` 也会展开；模型给的相对路径按会话目录解析 |

服务本身仍然只监听 `127.0.0.1`，要给手机/公网用照旧在页面里开「📱 手机」或隧道。

## 功能

### 会话
- **与 CLI 完全共享**：直接读 `~/.claude/projects/**/*.jsonl`，CLI 里聊过的这里能看到，这里续聊的 CLI 用 `--resume` 也能接上。
- **按目录分组**：左栏每个工作目录一张可折叠卡片，粘性分组头、每目录独立「＋」新建、组内按活跃时间排序。
- **会话操作**：悬停行内出现 ✎ 重命名 / 📌 置顶 / ⑂ 分叉 / 📦 归档 / 🗑 删除。
  - **📦 归档**：只是从列表里收起来，jsonl 一直都在，随时能恢复。
  - **🗑 删除**：二次确认后**真删**磁盘上的 jsonl，删了找不回来。
- **归档**：左下「📦 归档」，列出收起来的会话，单个 / 全部恢复，也能在这里彻底删除。
- **分叉**：复制会话文件并重写 sessionId，历史完整继承，原会话不受影响。
- **全文检索**：搜索框回车，跨所有会话搜正文，带命中片段、关键词高亮，点结果直接跳过去。
- **多标签**：打开的会话并列成标签页，后台会话有新输出时打小圆点；标签状态记在 localStorage，刷新后还在。

### Codex（双引擎）
- **一个服务、一个端口**：claude 和 codex 都在同一个 GUI 里跑。**用哪个 CLI 在新建会话时选**（输入框上方 新会话用：[Claude] [Codex]，只在没会话时出现）；已经有会话时跟着它自己的 CLI 走，点开旧会话绝不会被换成另一个引擎。/api/health 会返回两个 bin 的探测结果。
- **各用各的会话**：Claude 读 `~/.claude/projects/**/*.jsonl`，Codex 读 `~/.codex/sessions/**/rollout-*.jsonl`；左栏混排，Codex 的会话带绿色 `Codex` 徽标，两边互不覆盖、也不能互相 `--resume`。
- **渲染完全一致**：`codex exec --json` 的事件（`agent_message` / `reasoning` / `command_execution` / `file_change` / `turn.completed`）在服务端归一成 Claude 那套事件，所以工具卡、折叠成段、改动文件卡、用量条、中断、排队全都照旧可用。
- **`⇄` 交接（对话记忆一起交、但不换会话）**：点 ⇄ 只做两件事，**不切引擎、不新开会话**——
  1. 把整段对话摊平成 markdown **落盘**到 `<工作目录>/.claude-gui/handoff/`（正文保留原话，工具调用只留一行摘要，超过 400KB 才截断）；
  2. 把「接手简报」直接放进**当前输入框**：工作目录、项目记忆文件、转录路径、最近 4 条需求、上一轮结论、动过的文件、未提交的 `git status`。

  粘到哪由你决定——发在当前会话（让现在的 CLI 自己看看它做了什么），或者复制到另一个 CLI 的新会话里。接手方先读简报，**需要原话时再去读那份转录**（可以 grep）。这样上下文没丢，又不用把几十万 token 硬塞进输入框。转录和原会话文件都在简报里给了绝对路径。
- **权限映射**：`plan → 只读`、`auto/acceptEdits → workspace-write`、`bypass → danger-full-access`。⚠️ codex 0.164 在 Windows 上开沙箱会把**所有**命令执行挡掉，所以 Windows 下一律用 `danger-full-access`，plan 模式改成提示词约束（只分析不改文件）。
- **模型**：Codex 的模型来自 `~/.codex/config.toml`（`-m` 可覆盖），所以选中 Codex 时顶栏模型下拉是灰的；上下文上限也直接读配置里的 `model_context_window`。
- **密钥**：GUI 若是开机自启/服务方式启动，拿不到你后来加的环境变量；读不到 `env_key`（如 `ZS_API_KEY`）时会回读一次 Windows 用户环境变量再拉起 codex。


### 对话
- **顶栏只留高频**：工作目录 / 模型 / 权限档 / `⎇ git` / `⋯ 更多`。改动、分叉、记忆、导出、目标、批量、用量、备份、手机、主题都收进「更多」菜单（三组，每项带一句说明），点空白或 `Esc` 收起；窗口变窄时自动折行，不再挤成两行字。
- **流式输出**：`--include-partial-messages` 逐字显示；工具调用渲染成可折叠卡片，`Edit` 显示红绿 diff。
- **思考过程默认折叠**：`💭 思考过程 · 1,234 字 ▸` 折成一行（跑的当时也在折，不会一边想一边把回答顶下去），想看原话点一下展开，超过一屏内部滚动。
- **工具调用合并**：连续的工具调用并成一张卡（仿 dsh）——`✏️ 已编辑 3 个文件 +94 -23`，下面列出每个文件/命令，点行展开完整输入输出，点标题收起；超过 8 条先折成「全部 N 条」。
- **粘贴/拖入图片**：输入框 `Ctrl+V` 或拖文件进来，缩略图出现在上方；图片作为 Anthropic `image` 块进对话，历史也显示。长边 >1568px 自动压缩转 JPEG。
- **模型 / 权限档可切**：顶部下拉（`--model`、`--permission-mode`）。
- **命令面板**：`Ctrl+/` 或点命令按钮，支持 `/cost` `/context` `/compact` `/clear` `/model` `/resume`。
- **上下文用量条**：状态栏实时显示「已用 / 上限 · 百分比」，超 70% 变黄、超 90% 变红，旁边「压缩」按钮直接发 `/compact`。
- **消息大纲**：状态栏「☰ 大纲」，列出你问过的每个问题，点一下滚过去并高亮。
- **编辑上一条并重发**：用户消息悬停出现「✎ 编辑重发」，改完确认后从这条**之前**分叉出新会话并发送，原会话不动。
- **会话内查找**：`Ctrl+F`，高亮全部命中、`Enter`/`Shift+Enter` 上下跳、显示 `3/17`。
- **消息队列**：正在跑的时候再发消息会排队（输入框上方显示待发条数，带 ✕ 可删），这轮结束自动接着发；**中断**后队列保留但不自动发（按回车或点发送继续）。
- **随时能停**：跑的时候输入框右边的 ➤ 变成红色 ■（也按 `Esc`，或点状态栏「■ 中断」）。中断会连目标循环 / 批量排队一起停掉。
- **完成通知**：窗口在后台时，跑完弹 Windows 系统通知 + 提示音。
- **快捷键**：`Ctrl+K` 搜索、`Ctrl+N` 新建、`Ctrl+F` 会话内查找、`Ctrl+/` 命令、`Esc` 中断/关面板。

### 工程
- **文件树**：侧栏「文件」页签，懒加载浏览工作目录；单击文件把 `@相对路径` 插到输入框，双击预览。
- **预览不挡输入**：预览面板上沿贴状态栏、下沿停在输入框上方，顶栏和输入框始终能点（仿 dsh）。
- **预览可调宽**：拖面板左边缘改宽度（320px ~ 窗口宽-90px），双击边缘还原默认，宽度记在本地，下次打开还是这个宽度；手机上固定满宽。
  - 支持：图片（png/jpg/gif/webp/svg/bmp/ico）、PDF（内嵌浏览器阅读器）、Word `docx`（提取正文，表格还原成表格）、Excel `xlsx`（首个工作表渲染成表格）、`zip`（条目列表）、Markdown（渲染）、HTML（沙箱 iframe，脚本禁用）、以及各类代码/文本。
  - 不支持的格式（如老版 `.doc`/`.xls`、`.pptx`）可在预览面板用「用系统程序打开」或「在文件夹中显示」。
- **git 面板**：顶栏「⎇ git」，显示分支、改动统计、脏文件列表，点文件看 diff，「生成 commit message」把改动清单拼成 prompt 塞进输入框。
- **文件改动面板**：列出本会话改过的文件、每次操作、diff；工具执行前抢拍快照，可**一键还原**到改动前。
- **用量统计**：按日期 / 项目 / 模型汇总输入输出 token、消息数与**花费**。单价从网关 /model/info 拉取（10 分钟缓存），按 输入×单价 + 输出×单价 估算；网关不上报缓存字段时自动隐藏缓存列并注明。状态栏还会显示当前会话累计花费（≈$0.11）。
- **失败自动重试**：网关 429 / 5xx / 连接重置 / 超时，只要这一轮还没吐出正文，就按 3 秒、8 秒自动重试（最多 2 次），重试前会清掉上次可能已落盘的重复 user 消息。
- **长回复折叠**：超过 800 字的回复默认只露开头 340px，底部渐隐 + 「展开全文（N 字）」，点一下看全文再点收起；状态栏「折叠」可整体开关。
- **上下文自动压缩**：状态栏「自动压缩」默认开，上下文到 80% 自动发 `/compact`（3 分钟内不重复触发）。
- **自动会话标题**：会话刚开始时用小模型起 8~12 字标题（走网关最便宜的模型，起过名就缓存不再花钱）；会话行 `✦` 可手动重起。
- **消息时间戳**：每条消息带时间，悬停看完整时间；跨天自动显示 `月-日 时:分`。
- **会话文件损坏修复**：jsonl 末尾被截断时，顶部出现橙色提示条，点「备份并修复」丢掉坏行并留 `.bak` 备份。
- **搜索索引**：全文检索结果缓存在 `~/.claude-gui/search-index.json`，文件没变就直接用，重复搜索快 5 倍。
- **图片 OCR**：图片预览里点「识别文字」，调 Windows 自带 OCR 引擎（中英文），结果可一键插入输入框。
- **装成桌面应用（PWA）**：Edge/Chrome 里点右上「安装」或在菜单选「安装此站点」，之后是独立窗口 + 任务栏图标。
- **侧栏宽度 / 字号**：拖动侧栏右边缘的分隔条调宽（双击复位 310px），状态栏 `A−` `A+` 或 `Ctrl+=` / `Ctrl+-` 调字号，都记在浏览器里。
- **长会话分段渲染**：默认只画最近 80 条，顶部「↑ 显示更早的 60 条」按需展开，几百条的会话也不卡。
- **拖入任意文件**：图片照旧走粘贴上传；其他文件按文件名回工作目录反查，找到就插入 `@相对路径`。
- **并排 diff**：Edit 工具卡、改动面板、git 面板的 diff 都是左右对照（`@@` 分块保留），改动过大时自动退回上下对照。
- **项目记忆**：右上「记忆」直接编辑当前目录 `CLAUDE.md`。
- **计划模式**：权限档选 `plan`，它只出方案不动文件；底部弹出计划卡片，可以直接改条目，点「批准并执行」才真正跑（同一会话里自动切 auto 档）。
- **目标模式（在对话里开始）**：输入框敲 `/goal 想达成的事` 就进入讨论阶段 —— 之后这串对话就是目标本身，它只出计划、不动文件，你可以一问一答把要求聊清楚。想开工时点输入框上方目标条的「开始推进」（或计划卡片上的「按这个计划开始推进」），它才开始一轮轮自己干活。
  - 轮次不限；花费到 $3 自动停（超轮次 / 超花费 / 连续两轮没改文件都会停）。
  - **跑着的时候可以插嘴**：直接在输入框说话 —— 不会打断当前这一轮，会挂成「补充」，**下一轮开始就带上**（目标条显示 `· N 条补充待带入`）。想立刻停手就点角标「暂停 / 停止」；暂停期间说的话会等你点「继续」时一起带上。目标要是插嘴后立刻收工，结束理由里会写「有 N 条补充没赶上」。
  - **跑偏了要立刻改**：点目标条上的「⚡ 打断」—— 当场掐掉这一轮，按输入框里的话马上重开（输入框空着就是重跑这一轮）。
  - 达成时它自己输出 `GOAL_DONE: 证据`，再用 3~5 行小结（改了什么 / 怎么验证的 / 还剩什么），小结存在目标里，角标和面板里能回看。
  - 不想做了就点目标条的「取消」；刷新页面后如果还在讨论中，卡片和目标条都会回来。
  - 服务重启后活动目标自动转「暂停」，不会偷偷烧钱。
- **批量排队**：右上「⇉ 批量」一次贴多个问题（一行一条，或用 `---` 分块），按顺序自动跑，某条失败可按开关决定继续或停。
- **备份 / 还原**：右上「💾 备份」把整个 `~/.claude`（会话、设置、记忆、插件）打成 zip，30MB 约 3 秒；还原前会自动再备份一次当前状态，还原后缓存自动失效。
- **斜杠命令菜单**：输入框敲 `/` 弹出 22 条命令（`/compact` `/clear` `/cost` `/init` `/todos` …）带一行说明，`↑↓` 选、`Enter`/`Tab` 填入、`Esc` 关闭，继续打字自动过滤。
- **手机看进度（局域网）**：右上「📱 手机」开启局域网访问，得到一个带令牌的地址，手机浏览器打开就能看会话、发消息。只监听内网、只接受内网 IP + 令牌（cookie 记住 30 天）；窄屏下侧栏变成抽屉（☰ 打开，点遮罩 / ✕ / 选完会话自动收起，宽 70vw）。首次使用需点「放行防火墙」放行端口（会弹一次 UAC）。
- **手机顶栏只有一行**：`☰ + 工作目录 + 📁 + ⋯ 更多`；模型 / 权限两个下拉收进「更多」面板顶部，桌面端仍在顶栏。
- **公网访问（不在同一 WiFi 也能连）**：同一个面板里的「公网访问」用 Cloudflare 快速隧道，**不需要账号**，首次点开会自动下载约 35MB 的 `cloudflared.exe` 到 `~/.claude-gui/bin/`。隧道指向本机的局域网端口，公网地址同样要带令牌才能进，换令牌后旧链接立刻失效。地址每次重开都会变，流量经过 Cloudflare。也支持自定义命令（`{port}` 占位，可接 ngrok / `ssh -R` / frp）。
- **权限拦截提示**：权限档不允许的操作被拒时，对话里出现提示卡片，可一键切 `auto` 重试。
- **导出**：会话导成 Markdown。
- **主题切换**：`深色 → 浅色 → 跟随系统`，记在浏览器里。
- **选择文件夹**：工作目录右边的「📁」，弹 Windows 原生文件夹对话框。

## 工作方式

```
浏览器  ──SSE(/api/events)──►  读取事件流
   │
   └──POST /api/send──►  Node 服务  ──spawn──►  claude -p --input-format stream-json
                                                     --output-format stream-json
                                                     --include-partial-messages
```

每个会话一个常驻子进程（空闲 15 分钟回收）；同一会话连续对话复用进程。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/sessions` | 会话列表（合并元数据，过滤已归档）；`?hidden=1` 只看归档 |
| GET | `/api/session?id=` | 完整对话（归一化为 user/assistant/tool/text，含 usage） |
| GET | `/api/context?id=` | 当前会话上下文占用与上限 |
| GET | `/api/tree?dir=&rel=` | 懒加载目录（过滤 node_modules/.git 等） |
| GET | `/api/git?dir=` | 分支 / 改动统计 / 脏文件 |
| GET | `/api/git-diff?dir=&file=` | 单文件 diff |
| GET | `/api/file?path=` | 文件预览（图片/PDF/docx/xlsx/zip/md/html/文本） |
| POST | `/api/open` | `{path, mode:"default"\|"folder"}` 用系统程序打开 / 资源管理器定位 |
| POST | `/api/fork-at` | `{sessionId, beforeUserIndex}` 从某条用户消息前分叉 |
| POST | `/api/send` | `{cwd, sessionId?, text, model, permissionMode, images[]}` |
| GET | `/api/events` | SSE 事件流 |
| POST | `/api/interrupt` | 中断当前轮次 |
| GET | `/api/search?q=` | 全库全文检索 |
| GET | `/api/usage` | 用量统计 |
| GET | `/api/changes?id=` | 本会话文件改动 + 快照状态 |
| POST | `/api/revert` | `{sessionId, toolUseId}` 按快照还原 |
| POST | `/api/session-meta` | `{id, title?, pinned?, archived?}` 改标题/置顶/归档 |
| POST | `/api/session-delete` | `{id}` 真删：把 jsonl 从磁盘删掉（不可恢复） |
| POST | `/api/fork` | `{sessionId}` 复制分叉 |
| GET/POST | `/api/memory` | 读写某目录 `CLAUDE.md` |
| POST | `/api/pick-folder` | 弹原生文件夹选择框 |
| GET | `/api/health` | 服务状态 |
| GET | `/api/lan` | 局域网访问状态、地址、令牌 |
| POST | `/api/lan-toggle` | `{enabled}` 开关手机访问（监听 0.0.0.0:PORT+1） |
| POST | `/api/lan-rotate` | 更换访问令牌（旧链接立即失效） |
| POST | `/api/lan-firewall` | 弹 UAC 给端口加防火墙放行规则 |
| GET | `/api/tunnel` | 公网隧道状态（地址、是否下载中、错误） |
| POST | `/api/tunnel` | `{action: start\|stop, kind: cloudflare\|custom, cmd?}` 开关公网隧道 |
| GET | `/api/plan` | 当前会话的计划（`?id=`） |
| POST | `/api/plan-action` | `{id, action: approve\|reject\|save\|accept, text?}` 批准/放弃计划（`accept` 只标记不执行） |
| POST | `/api/goal-draft` | `{sessionId, cwd, objective}` 进入目标讨论阶段（之后 `/api/send` 带 `goalArmed` 即按 plan 档跑） |
| GET | `/api/goal` | 目标状态（`?id=`） |
| POST | `/api/goal` | `{sessionId, cwd, objective, maxRounds, costLimit}` 启动目标 |
| POST | `/api/goal-action` | `{sessionId, action: pause\|resume\|done\|stop}` |
| GET | `/api/backups` | 备份列表 |
| POST | `/api/backup` | 立即打包 `~/.claude` |
| POST | `/api/restore` | `{file}` 还原（先自动备份现状） |
| GET | `/api/session-health?id=` | 会话 jsonl 有多少行读不出来 |
| POST | `/api/session-repair` | `{id}` 备份并删掉损坏行 |
| POST | `/api/auto-title` | `{id, force?}` 用小模型生成短标题 |
| POST | `/api/ocr` | `{path}` 调 Windows OCR 识别图片文字 |
| GET | `/api/find-file?dir=&name=` | 按文件名反查相对路径（拖入文件用） |

## 数据落点

| 内容 | 位置 |
|---|---|
| 会话原始记录 | `~/.claude/projects/**/*.jsonl`（与 CLI 共用；只在「备份并修复」时改写，改动前留 .bak） |
| 重命名/置顶/归档/自动标题 | `~/.claude-gui/meta.json` |
| 计划 / 目标状态 | `~/.claude-gui/meta.json` 里的 `plan` / `goal` 字段（跨重启保留） |
| zip 备份 | `~/.claude-gui/backups/claude-<时间戳>.zip`（+ 同名 `.json` 清单） |
| 搜索索引 | `~/.claude-gui/search-index.json`（按 mtime+size 失效） |
| 改动快照 | `~/.claude-gui/snapshots/<sessionId>/<toolUseId>.json` |

## 已知限制

- **权限批准 UI 做不了**：`claude -p` 模式下权限请求不会送到客户端（试过 `--permission-prompts host`，没有 MCP 权限工具时仍直接拒绝）。所以工具被拦时只能提示 + 一键切 `auto`，不能逐条批准。真正需要的话得实现一个 MCP `permission-prompt-tool`。
- **快照有竞态**：快照是在收到工具调用事件后、工具执行前同步读取的，通常能抢到；极小概率文件已被改写，此时"还原"会写成改后内容。面板里会标"无快照"当抓取失败。
- 服务只监听 `127.0.0.1`；密钥仍只在 `~/.claude/settings.json`，本工具不存任何 key。
- 换 claude 安装位置用 `CLAUDE_BIN` 环境变量。

## 开发自测

```powershell
cd D:\tools\claude-gui\.devtest
node run-all.mjs          # 一条命令跑全套（离线 jsdom + 接口 + 真浏览器），会自动装 jsdom、跑完把测试会话藏起来
node run-all.mjs --e2e    # 再加上真花钱的端到端（plan → 批准 → 执行、/goal 讨论 → 推进、插嘴、打断）
node run-all.mjs --only=goal   # 只跑名字里带 goal 的
```

单个套件：

```powershell
node render-test.mjs <sessionId>   # 渲染回归（按 80 条窗口算期望值）
node ui-test.mjs <sessionId>       # 交互回归（面板/检索/命令）
node four-test.mjs                 # 计划卡片 / /goal 讨论→推进 / 插嘴 / 打断 / 批量排队 / 备份还原（网络 mock）
node toolmenu-test.mjs             # 顶栏「更多」菜单：分组 / 开合 / 点完收起
node linux-smoke.mjs               # 假装成 linux 跑一遍平台分支（备份/tar.gz/防火墙/OCR 提示）
node mobile-drawer.mjs             # 真 Edge 390×844：抽屉宽度、遮罩关闭、选会话自动收
node goal-plan-e2e.mjs             # /goal 讨论 → 计划 → 开始推进 → 真写文件
node goal-say-e2e.mjs              # 跑着插嘴：下一轮真的带上
node goal-break-e2e.mjs            # ⚡ 打断：掐掉当前轮按新要求重开
node plan-goal-test.mjs            # plan → 批准 → 执行；目标循环 + 花费护栏
```




