# Telegram 机器人（DSH 插件）

为 DeepSeek Harness 左侧栏添加 **Telegram** 入口：既能查看和回复消息，也能在 Telegram 里选择工作区与对话，把文字或文件发进该对话继续任务并收回执行结果。

## 安装

需要带 Web UI 的 DSH 0.4 系列版本（见 `engines.dsh`）。插件由纯 JavaScript 和静态浏览器资源组成，没有构建步骤或额外依赖。

从 GitHub 安装到指定 profile（把 `<profile>` 换成目标 profile 名称）：

```powershell
dsh plugin --profile <profile> add github:yuedaochangmendian/dsh-telegram-bot
```

安装后，在 **插件** 中启用 **Telegram 机器人**，左侧栏会出现 **Telegram**。

## 功能

- 通过 Telegram Bot API 长轮询接收消息，无需公网 Webhook。
- 只接受 `allowedUserIds` 中用户本人的私聊文本和文件消息；群聊、其他用户和 Bot 的消息会被忽略。
- 在 Telegram 里用内联按钮或命令选择 DSH 工作区与对话；选定后直接发送文字或文件就会继续该 Session 的任务。
- 支持从 Telegram 发来的文件消息：`document`，以及 `photo`（取最大尺寸）、`animation`、`audio`、`voice`、`video`、`video_note`。机器人通过 Bot API 下载后（单个不超过 20 MB），按 DSH 附件规则保存并附在用户消息中，说明文字会一并提交；纯文件消息也会生成只含附件的用户消息。未选择工作区或对话时不会下载文件。
- 选中对话的确认消息和 `/current` 会用 **【Telegram 聊天】** 与 **【DSH 对话】** 两个上下文区块说明：你正在哪里发消息、将续写哪个工作区/对话，并在 **【最近对话】** 下列出该 DSH 对话最近的真实用户与助手文本交流（最多 4 条，并保留最近一条用户提问）。Telegram 摘要按“发言人 · 时间”和正文分块显示，保留段落、列表与换行；系统注入的上下文、思考过程和工具调用不会显示。
- 侧栏桥接卡片并列显示这两个上下文和同一份最近交流，其中最近对话采用左右气泡：用户消息靠右、助手消息靠左，带角色和时间，正文保留多行排版，长段落更易阅读。
- 最近交流通过 DSH 的会话历史接口读取：工具调用密集时会自动向更早记录翻页；读取失败会提示并保留上次成功读取的内容。最近交流缓存 15 秒，失败后 30 秒再重试。
- 支持 `/new [标题]` 在当前工作区新建并选择对话，`/current` 查看选择，`/detach` 解除绑定。
- 连接成功后会在 Telegram 客户端注册私聊快捷指令菜单：输入 `/` 或点击聊天里的菜单按钮，即可选择 `/workspaces`、`/sessions`、`/current`、`/new`、`/detach`、`/help`，无需手动输入完整命令。菜单说明默认中文，并为英文客户端提供英文说明。
- 助手回复和侧栏输入框主动发送的消息支持 **Markdown 富文本**：粗体、斜体、删除线、行内代码、代码块、链接、标题、列表和引用会转换为 Telegram MarkdownV2 渲染；未配对的标记和普通标点会被安全转义。若 Telegram 拒绝解析，会自动回退为纯文本重新发送。
- 当助手通过 DSH 的 `present` 工具交付文件，或在回复中用本地绝对路径 Markdown 链接引用文件时，机器人会在文字回复之后把这些文件作为 Telegram 文档发送。交付描述会用作文件说明；同一轮内重复的交付和链接会去重。单轮最多发送 10 个文件，单个文件不超过 Telegram Bot API 的 50 MB 上限。
- 文件缺失、超过大小限制、数量超过上限或上传失败时，机器人会在回复后给出明确的“文件未全部发送”提示，不会阻止文字回复和其他文件发送。
- 每个聊天有串行消息队列（默认最多等待 12 条）；任务完成后把助手回复发回 Telegram，长回复分段并在超出上限时提示截断。
- 在左侧栏打开后，**消息对话区是页面主体**：聊天卡片占满剩余高度，消息在卡片内滚动；Telegram 聊天与 DSH 对话压缩为输入区上方的细栏。机器人信息、连接统计、DSH 桥接详情（含最近对话）和 Token 设置收进默认收起的 **连接与概览**，仍可向默认接收者直接发送 Telegram 消息。展开概览不会压缩对话区，详情在原位下方展开，由页面滚动查看。
- 最近消息区支持 **经典 / 纸笺 / 薄荷** 三套消息主题，在“消息主题”里点选即可切换；选择保存在本机浏览器的 localStorage。消息区还会自动生成日期分隔、发送者头像和连续消息分组。
- Bot Token 通过 DSH Host 验证后写入本机凭据库（`dsh-telegram-bot/bot`），不会出现在插件配置、页面、状态接口或日志中。
- 最近 80 条消息、统计信息、每个聊天的选中工作区/对话和显示标题保存在本机 `$DSH_HOME/telegram-bot/state.json`，Token 不在该文件中。

## 配置

插件自带的 `cordis.patch.yml` 只声明插件行，不包含个人配置。在 DSH 的 profile 目录（`$DSH_HOME/profiles/<profile>/cordis.patch.yml`）追加如下覆盖，把 `123456789` 换成你自己的 Telegram 数字用户 ID：

```yaml
- id: dsh-telegram-bot
  config:
    allowedUserIds:
      - 123456789
    defaultChatId: 123456789
    pollTimeoutSeconds: 25
```

可用的非敏感配置字段：

| 字段 | 说明 | 默认值 |
|---|---|---|
| `allowedUserIds` | 允许私聊的用户 ID 列表，正整数 | 空 |
| `defaultChatId` | 面板主动发消息的聊天 ID；必须位于 `allowedUserIds` 中 | 白名单第一项 |
| `pollTimeoutSeconds` | `getUpdates` 长轮询秒数，范围 5–50 | `25` |
| `proxyUrl` | 可选的 HTTP(S) 代理地址；空字符串强制直连；省略时自动读取环境变量与 Windows 系统代理 | 自动 |

`defaultChatId` 可以省略，默认使用白名单第一项；它必须位于 `allowedUserIds` 中。修改配置后，在 **插件** 中重新加载插件（或重新启动 DSH）即可。

## 使用

1. 在 **插件** 中启用 **Telegram 机器人**，左侧栏会出现 **Telegram**。
2. 打开页面；如果尚未保存 Token，在 **连接一个 Telegram Bot** 卡片中粘贴 Bot Token 并点击 **保存并连接**。Token 输入框默认隐藏，可用 **显示 / 隐藏** 切换查看。已连接时页面默认只显示紧凑标题栏与消息对话区，点击底部 **连接与概览** 可以展开机器人信息、桥接详情和 Token 设置；展开时对话区保持原有高度，页面自动滚到概览详情，收起后详情隐藏。
3. 在 Telegram 里给 Bot 发送 `/workspaces`（也可直接输入 `/` 或打开聊天菜单选择快捷指令），点击一个工作区按钮；随后点击一个对话按钮（或发送 `/use 编号`）。快捷指令包括：`/workspaces` 选择工作区、`/sessions` 选择对话、`/current` 查看当前绑定、`/new` 新建对话、`/detach` 解除绑定、`/help` 查看帮助。
4. 选定对话后，直接发送文字就会交给该对话继续任务；也可以发送文件或图片作为附件。文件会先下载并保存为 DSH 附件，然后连同说明文字进入该对话；完成后回复会发回 Telegram。

例如选中对话后，机器人会把 **Telegram 聊天**（与 Bot 的私聊、聊天 ID）和 **DSH 对话**（工作区与路径、对话标题、运行状态、最近交流）分开展示，避免把“当前聊天”和“被续写的 DSH 会话”混在一起。

也可以完全使用文字命令：

| 命令 | 作用 |
|---|---|
| `/workspaces`（或 `/ws`） | 列出工作区，并显示可选按钮 |
| `/workspace <编号>` | 选择工作区并列出其对话 |
| `/sessions`（或 `/ls`） | 列出当前工作区的对话 |
| `/use <编号>` | 选择当前工作区的一个对话 |
| `/new [标题]` | 在当前工作区新建并选择对话 |
| `/current`（或 `/status`） | 查看工作区、对话、最近交流和运行、排队状态 |
| `/detach`（或 `/unbind`） | 解除当前对话绑定，保留工作区 |
| `/help`（或 `/start`） | 显示帮助 |

面板中的**上方输入框只直接向 Telegram 发送消息**；要推进 DSH 对话，请在 Telegram 里给 Bot 发文字或文件。对话执行期间继续发文字或文件会进入该聊天的等待队列；切换工作区或选择另一个对话会取消尚未发送的排队消息，但不会取消已经在 DSH 中运行的任务。

更换 Token 位于 **连接与概览 → Token 与安全** 中；收起概览会同时隐藏 Token 输入并取消待确认的断开操作。断开连接会移除凭据库中的 Token，但保留本机消息记录。

## 安全与限制

- **白名单用户可以把消息送进 DSH 对话，从而触发 Agent 及其现有工具权限**。请只把可信的 Telegram 用户 ID 加入 `allowedUserIds`。
- Telegram 桥接使用 DSH 的 `sessionController` 恢复所选对话并提交普通用户消息，任务沿用该 Session 的模型、权限与工具；它不会绕过 DSH 的权限审批。
- 需要用户在 DSH 中确认、批准或回答的问题不会由机器人代为处理；机器人会停止等待并提示你到 DSH 处理，之后可继续发消息。
- 机器人会一直等待已提交消息的结果，不设总等待时限；任务执行超过 1 分钟时会发送一次“仍在执行”提示。需要在 DSH 中确认、批准或回答时仍会结束本轮等待并提示你处理；插件停用或重载会停止等待，DSH 任务本身继续运行。单条助手回复最多发送 4 段（约 15600 字符），更长的部分会提示到 DSH 查看。出站文件每轮最多 10 个、单个不超过 50 MB；不向群聊或频道提供服务；子 Agent/侧边对话、空白对话和归档对话不会出现在可选列表中。
- 文件转发只读取当前 DSH Host 本地可访问的普通文件，来源限于本轮 `deliverables/presented` 事件和助手文字中的本地绝对路径 Markdown 链接；不会递归发送目录，也不会把代码块中的示例链接当作文件。文件会发送到当前白名单私聊，请不要在回复中链接不希望出现在 Telegram 的敏感文件。
- Host 路由使用 DSH 的 `auth: 'required'` 认证并检查所有者身份；页面只通过同源接口访问 Bot。
- 快捷指令菜单通过 Bot API `setMyCommands` 同步到私聊范围，菜单内容只包含命令名与说明，不包含 Token、消息或对话数据；它会覆盖该 Bot 在私聊范围的原有指令菜单。同步失败只记录警告，不影响消息收发；启动、保存或更换 Token 时会重新同步。在输入框输入 `/` 或在快捷菜单中点选后，仍需发送该指令消息才会执行。
- 从 Telegram 发往 DSH 支持私聊文本和文件消息（`document`、`photo`、`animation`、`audio`、`voice`、`video`、`video_note`）；贴纸、位置、联系人等其他消息类型仍会提示不支持。下载受 Telegram Bot API 的 20 MB 限制；超过上限、下载失败或 DSH 附件校验失败会在 Telegram 中提示。仍不支持群聊、频道、编辑消息、Webhook 或自动重连以外的投递保证。
- Telegram 长轮询由本机网络访问 `api.telegram.org`；插件会先读取 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 等环境变量和 Windows 系统代理，也可在配置里设置 `proxyUrl`（当前仅支持 `http://` 或 `https://` 代理，不支持 SOCKS）。修改配置后重新加载插件，代理自动探测结果会在每次插件加载时刷新。
- 如果另一个程序正在轮询同一个 Bot，或该 Bot 设置了 Webhook，Telegram 会返回冲突，页面会提示并进入异常状态。
- 本机消息记录按 DSH 用户权限保存（文件模式 `0600`，Windows 上由用户目录权限控制），不提供云端同步。

## 开发与测试

```powershell
node --test
```

测试使用本地假 Telegram API、临时 `DSH_HOME`、模拟工作区/会话服务和内存凭据库，覆盖选择工作区/对话、回调按钮、`/new`、`/detach`、排队、需要 DSH 确认的提示、长时间等待、长回复分段，以及最近交流的提取、多行排版、翻页、失败回退、`/current`、上下文确认消息和侧栏气泡卡片，还包括文件交付事件、本地文件链接提取、去重、multipart 文档上传、缺失文件提示和 Host 端到端发送，以及入站文件消息解析、文件下载、20 MB 限制、DSH 文件上传凭据与 Host 端到端附件提交；不会向 Telegram 发送真实消息。

---

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
