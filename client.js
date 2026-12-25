window.__ModuleLoader__.load({
  id: '@local/dsh-telegram-bot',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'dsh-telegram-bot'
    const PANEL_ID = 'dsh-telegram-bot'
    const API_PREFIX = '/plugins/dsh-telegram-bot'
    const MESSAGE_THEMES = ['classic', 'paper', 'mint']
    const MESSAGE_THEME_KEYS = { classic: 'themeClassic', paper: 'themePaper', mint: 'themeMint' }
    const MESSAGE_THEME_KEY = 'dsh-telegram-bot:message-theme'

    const zh = {
      panel: 'Telegram',
      kicker: 'TELEGRAM BOT',
      title: 'Telegram 消息台',
      subtitle: '在 DSH 中查看与回复 Telegram 私聊消息。',
      refresh: '刷新状态',
      refreshing: '正在刷新…',
      disconnect: '断开连接',
      confirmDisconnect: '再次点击确认断开',
      disconnecting: '正在断开…',
      cancel: '取消',
      dismiss: '关闭提示',
      loading: '正在加载 Telegram 状态…',
      loadFailed: '无法读取 Telegram 状态。',
      loadFailedHint: '请确认 DSH Host 正在运行，然后重试。',
      retry: '重试',
      setupTitle: '连接一个 Telegram Bot',
      setupText: '在 Telegram 中通过 @BotFather 创建或打开 Bot，复制 Bot Token 后粘贴到下方。',
      tokenLabel: 'Bot Token',
      tokenPlaceholder: '粘贴 Bot Token',
      showToken: '显示',
      hideToken: '隐藏',
      showTokenLabel: '显示 Bot Token',
      hideTokenLabel: '隐藏 Bot Token',
      tokenHint: '已保存的 Token 不会在页面回显；当前输入的 Token 可用「显示 / 隐藏」切换查看，且只会发送给本机 DSH Host 验证并保存到凭据库。',
      saveToken: '保存并连接',
      savingToken: '正在验证并连接…',
      detailsTitle: 'Token 与安全',
      securityNote: 'Token 保存在 DSH 本机凭据库。页面只与同源的 DSH Host 路由通信，由 Host 访问 Telegram Bot API。',
      changeTokenLabel: '更换 Bot Token',
      changeTokenHint: '保存新 Token 前会先向 Telegram 验证；无效的 Token 不会覆盖现有凭据。',
      statusStarting: '正在启动',
      statusNotConfigured: '尚未连接',
      statusConnecting: '正在连接',
      statusConnected: '已连接',
      statusReconnecting: '正在重连',
      statusError: '连接异常',
      lastSync: '上次同步',
      neverSynced: '尚未同步',
      targetLabel: '默认发送至',
      allowlistLabel: '白名单用户',
      botFallbackName: 'Telegram Bot',
      connectingNote: '正在等待 Telegram 返回 Bot 信息。',
      noRecipientTitle: '未配置接收者',
      noRecipientText: '请在插件配置的 allowedUserIds 中添加你的 Telegram 用户 ID，然后重新加载插件。',
      receivedStat: '已接收',
      sentStat: '已发送',
      ignoredStat: '已拦截',
      chatTitle: '最近消息',
      chatSubtitle: '仅接收白名单用户的私聊',
      emptyTitle: '还没有消息',
      emptyText: '在 Telegram 里给 Bot 发送一条消息，或在下方主动发送一条。',
      authorYou: '你',
      authorBot: 'Bot',
      unsupportedMessage: '此消息类型暂不支持（当前支持文本和文件消息）。',
      inputLabel: '发送给 Bot 用户的消息',
      messagePlaceholder: '输入消息，使用 Ctrl/⌘ + Enter 发送…',
      send: '发送',
      sending: '正在发送…',
      sendHint: 'Ctrl/⌘ + Enter 发送',
      composerDisabled: '连接 Bot 并配置白名单用户后即可发送消息。',
      toastSent: '消息已发送。',
      toastSaved: 'Telegram Bot 已连接。',
      toastRefreshed: '连接状态已刷新。',
      toastDisconnected: '已断开 Bot，并从 DSH 凭据库移除 Token。',
      requestFailed: '请求失败，请确认 DSH 仍在运行。',
      actionFailed: '操作失败，请稍后重试。',
      errTokenInvalid: 'Bot Token 无效或已失效，请检查后重试。',
      errConflict: '另一个程序正在轮询同一 Bot，或该 Bot 已设置 Webhook。',
      errUnreachable: '无法连接 Telegram，请检查本机网络或代理设置。',
      errRateLimited: 'Telegram 请求过于频繁，请稍后重试。',
      errForbidden: 'Telegram 拒绝了请求，请检查 Bot 的权限。',
      errTokenEmpty: '请输入 Bot Token。',
      errMessageEmpty: '请输入要发送的消息。',
      errMessageTooLong: '消息不能超过 4096 个字符。',
      errNotConnected: '请先连接 Telegram Bot。',
      errNoRecipient: '尚未配置允许接收消息的 Telegram 用户 ID。',
      errForbiddenOwner: '仅 DSH 的所有者可以操作 Telegram 连接。',
      errSaveFailed: '无法保存 Bot Token，请稍后重试。',
      errDisconnectFailed: '无法断开 Bot 连接，请稍后重试。',
      errTelegramApi: 'Telegram API 请求失败，请稍后重试。',
      errLoadState: '无法读取 Telegram 状态。',
      errCredentials: '无法读取 DSH 凭据库。',
      errStartup: 'Telegram 插件启动失败，请重新加载插件。',
      errPoll: 'Telegram 轮询异常停止，请点击刷新重试。',
      bridgeTitle: 'DSH 对话桥接',
      bridgeDescription: '在 Telegram 中发送 /workspaces 选择工作区，再点击对话或发送 /use 编号选择对话。之后直接发文字或文件即可继续任务；任务运行中再发消息会立即插队。',
      bridgeNoSelection: '尚未选择 DSH 对话。在 Telegram 中发送 /workspaces 开始。',
      bridgeWorkspace: '工作区',
      bridgeSession: '对话',
      bridgeStatus: '状态',
      bridgeRunning: '执行中',
      bridgeIdle: '空闲',
      bridgeQueued: '队列',
      bridgeCommands: '常用命令：/workspaces · /sessions · /current · /new [标题] · /detach',
      bridgeComposerNote: '上方输入框仅直接向 Telegram 发消息；要推进 DSH 对话，请在 Telegram 里给 Bot 发文字或文件；任务运行中发送会立即插队。',
      bridgeTelegramContext: 'Telegram 聊天',
      bridgeTelegramPrivate: '与 Bot 的私聊',
      bridgeChatId: '聊天 ID',
      bridgeDshContext: 'DSH 对话',
      bridgeRecent: '最近对话',
      bridgeRecentLoading: '正在读取最近对话…',
      bridgeRecentEmpty: '暂无可显示的文本消息。',
      bridgeRecentError: '暂时无法读取最近对话。',
      bridgeRecentStale: '暂时无法刷新，以下是上次读取的内容。',
      bridgeRecentUser: '你',
      bridgeRecentAssistant: '助手',
      overviewShow: '连接与概览',
      overviewHide: '收起概览',
      overviewToggleAria: '展开或收起连接与对话信息',
      contextStripAria: '当前 Telegram 聊天与 DSH 对话的对应关系',
      bridgeNoSelectionShort: '未选择 DSH 对话',
      messageTheme: '消息主题',
      themeClassic: '经典',
      themePaper: '纸笺',
      themeMint: '薄荷',
      today: '今天',
      yesterday: '昨天',
    }

    const en = {
      panel: 'Telegram',
      kicker: 'TELEGRAM BOT',
      title: 'Telegram desk',
      subtitle: 'Read and reply to Telegram private messages from DSH.',
      refresh: 'Refresh status',
      refreshing: 'Refreshing…',
      disconnect: 'Disconnect',
      confirmDisconnect: 'Click again to disconnect',
      disconnecting: 'Disconnecting…',
      cancel: 'Cancel',
      dismiss: 'Dismiss notification',
      loading: 'Loading Telegram status…',
      loadFailed: 'Unable to read Telegram status.',
      loadFailedHint: 'Make sure the DSH Host is running, then try again.',
      retry: 'Retry',
      setupTitle: 'Connect a Telegram bot',
      setupText: 'Create or open your bot through @BotFather in Telegram, then paste its Bot Token below.',
      tokenLabel: 'Bot Token',
      tokenPlaceholder: 'Paste Bot Token',
      showToken: 'Show',
      hideToken: 'Hide',
      showTokenLabel: 'Show Bot Token',
      hideTokenLabel: 'Hide Bot Token',
      tokenHint: 'A saved Token is never echoed on this page. A Token you are entering can be revealed with Show/Hide and is sent only to the local DSH Host for validation and storage.',
      saveToken: 'Save and connect',
      savingToken: 'Validating and connecting…',
      detailsTitle: 'Token & security',
      securityNote: 'The Token stays in the DSH local credential store. This page talks only to same-origin DSH Host routes; the Host calls the Telegram Bot API.',
      changeTokenLabel: 'Replace Bot Token',
      changeTokenHint: 'A new Token is validated with Telegram before saving; an invalid Token will not replace the current credential.',
      statusStarting: 'Starting',
      statusNotConfigured: 'Not connected',
      statusConnecting: 'Connecting',
      statusConnected: 'Connected',
      statusReconnecting: 'Reconnecting',
      statusError: 'Connection error',
      lastSync: 'Last sync',
      neverSynced: 'Not synced yet',
      targetLabel: 'Default recipient',
      allowlistLabel: 'Allowlisted users',
      botFallbackName: 'Telegram Bot',
      connectingNote: 'Waiting for Telegram to return the bot profile.',
      noRecipientTitle: 'No recipient configured',
      noRecipientText: 'Add your Telegram user ID to allowedUserIds in the plugin configuration, then reload the plugin.',
      receivedStat: 'Received',
      sentStat: 'Sent',
      ignoredStat: 'Blocked',
      chatTitle: 'Recent messages',
      chatSubtitle: 'Private chats from allowlisted users only',
      emptyTitle: 'No messages yet',
      emptyText: 'Send your bot a message in Telegram, or send one from the box below.',
      authorYou: 'You',
      authorBot: 'Bot',
      unsupportedMessage: 'This message type is not supported yet (text and file messages are supported).',
      inputLabel: 'Message to send to the bot user',
      messagePlaceholder: 'Write a message…',
      send: 'Send',
      sending: 'Sending…',
      sendHint: 'Ctrl/⌘ + Enter to send',
      composerDisabled: 'Connect a bot and configure an allowlisted user before sending messages.',
      toastSent: 'Message sent.',
      toastSaved: 'Telegram bot connected.',
      toastRefreshed: 'Connection status refreshed.',
      toastDisconnected: 'Bot disconnected and its Token removed from the DSH credential store.',
      requestFailed: 'Request failed. Make sure DSH is still running.',
      actionFailed: 'The operation failed. Please try again.',
      errTokenInvalid: 'The Bot Token is invalid or has expired. Check it and try again.',
      errConflict: 'Another process is polling this bot, or a webhook is set for it.',
      errUnreachable: 'Cannot reach Telegram. Check this machine’s network or proxy settings.',
      errRateLimited: 'Telegram is rate limiting requests. Try again shortly.',
      errForbidden: 'Telegram rejected the request. Check the bot’s permissions.',
      errTokenEmpty: 'Enter a Bot Token.',
      errMessageEmpty: 'Enter a message to send.',
      errMessageTooLong: 'Messages cannot exceed 4,096 characters.',
      errNotConnected: 'Connect a Telegram bot first.',
      errNoRecipient: 'No allowed Telegram recipient is configured yet.',
      errForbiddenOwner: 'Only the DSH owner can manage this Telegram connection.',
      errSaveFailed: 'Could not save the Bot Token. Please try again.',
      errDisconnectFailed: 'Could not disconnect the bot. Please try again.',
      errTelegramApi: 'The Telegram API request failed. Please try again.',
      errLoadState: 'Unable to read Telegram status.',
      errCredentials: 'Unable to read the DSH credential store.',
      errStartup: 'The Telegram plugin failed to start. Reload the plugin.',
      errPoll: 'Telegram polling stopped unexpectedly. Refresh to try again.',
      bridgeTitle: 'DSH conversation bridge',
      bridgeDescription: 'In Telegram, send /workspaces to choose a workspace, then tap a conversation or use /use with its number. Send text or files afterwards to continue that task. Messages sent while it is running steer into its next step immediately.',
      bridgeNoSelection: 'No DSH conversation selected. Send /workspaces in Telegram to start.',
      bridgeWorkspace: 'Workspace',
      bridgeSession: 'Conversation',
      bridgeStatus: 'Status',
      bridgeRunning: 'Running',
      bridgeIdle: 'Idle',
      bridgeQueued: 'Queued',
      bridgeCommands: 'Commands: /workspaces · /sessions · /current · /new [title] · /detach',
      bridgeComposerNote: 'The composer above sends a direct Telegram message; send text or files in Telegram to continue the DSH conversation. Messages sent while it is running steer into it immediately.',
      bridgeTelegramContext: 'Telegram chat',
      bridgeTelegramPrivate: 'Private chat with bot',
      bridgeChatId: 'Chat ID',
      bridgeDshContext: 'DSH conversation',
      bridgeRecent: 'Recent conversation',
      bridgeRecentLoading: 'Reading recent conversation…',
      bridgeRecentEmpty: 'No text messages to show yet.',
      bridgeRecentError: 'Unable to read the recent conversation.',
      bridgeRecentStale: 'Unable to refresh; showing the last read messages.',
      bridgeRecentUser: 'You',
      bridgeRecentAssistant: 'Assistant',
      overviewShow: 'Connection & overview',
      overviewHide: 'Hide overview',
      overviewToggleAria: 'Show or hide connection and conversation details',
      contextStripAria: 'Current link between the Telegram chat and DSH conversation',
      bridgeNoSelectionShort: 'No DSH conversation selected',
      messageTheme: 'Message theme',
      themeClassic: 'Classic',
      themePaper: 'Paper',
      themeMint: 'Mint',
      today: 'Today',
      yesterday: 'Yesterday',
    }

    const STATUS_KEYS = {
      starting: 'statusStarting',
      not_configured: 'statusNotConfigured',
      connecting: 'statusConnecting',
      connected: 'statusConnected',
      reconnecting: 'statusReconnecting',
      error: 'statusError',
    }

    const ERROR_KEYS = {
      telegram_token_invalid: 'errTokenInvalid',
      telegram_conflict: 'errConflict',
      telegram_unreachable: 'errUnreachable',
      telegram_rate_limited: 'errRateLimited',
      telegram_forbidden: 'errForbidden',
      telegram_api_error: 'errTelegramApi',
      token_empty: 'errTokenEmpty',
      token_invalid_format: 'errTokenInvalid',
      token_too_long: 'errTokenInvalid',
      message_empty: 'errMessageEmpty',
      message_too_long: 'errMessageTooLong',
      not_connected: 'errNotConnected',
      no_recipient: 'errNoRecipient',
      forbidden: 'errForbiddenOwner',
      save_failed: 'errSaveFailed',
      disconnect_failed: 'errDisconnectFailed',
      credentials_unavailable: 'errCredentials',
      startup_failed: 'errStartup',
      poll_failed: 'errPoll',
    }

    const STYLES = `
.tg-page {
  box-sizing: border-box;
  height: 100%;
  overflow-y: auto;
  --tg-accent: #2b9bd7;
  color: var(--dsw-alias-label-primary);
  background:
    radial-gradient(900px 420px at 14% -8%, color-mix(in srgb, var(--tg-accent) 13%, transparent), transparent 70%),
    var(--dsw-alias-bg-base);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  padding: calc(var(--dsh-frame-top-clearance, 0px) + 14px) clamp(16px, 3.5vw, 36px) 18px;
}
.tg-page *, .tg-page *::before, .tg-page *::after { box-sizing: border-box; }
.tg-shell {
  width: 100%;
  max-width: 960px;
  height: 100%;
  min-height: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.tg-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 20px;
  margin-bottom: 0;
}
.tg-heading {
  display: flex;
  align-items: center;
  flex: 1 1 220px;
  flex-wrap: wrap;
  gap: 9px;
  min-width: 0;
}
.tg-kicker {
  margin: 0 0 5px;
  color: color-mix(in srgb, var(--tg-accent) 68%, var(--dsw-alias-label-primary));
  font-size: 11px;
  font-weight: 650;
  letter-spacing: .12em;
}
.tg-title {
  margin: 0;
  font-size: 20px;
  line-height: 1.25;
  font-weight: 650;
  letter-spacing: -.01em;
}
.tg-title-mark {
  flex: none;
  width: 30px;
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9px;
  background: linear-gradient(140deg, #45b7ea, #1f8ec6);
  color: #fff;
  box-shadow: 0 2px 6px color-mix(in srgb, #1f8ec6 26%, transparent);
}
.tg-handle {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
}
.tg-subtitle {
  margin: 7px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
}
.tg-header-actions {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}
.tg-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.tg-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}
.tg-status-success { color: var(--dsw-alias-state-success-primary); }
.tg-status-warn { color: var(--dsw-alias-state-warn-primary); }
.tg-status-error { color: var(--dsw-alias-state-error-primary); }
.tg-status-idle { color: var(--dsw-alias-label-secondary); }
.tg-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 7px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 550;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color .15s ease, border-color .15s ease, opacity .15s ease;
}
.tg-button:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.tg-button:disabled { opacity: .52; cursor: default; }
.tg-button-primary {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary);
  color: var(--dsw-alias-bg-base);
  font-weight: 650;
}
.tg-button-primary:hover:not(:disabled) {
  background: var(--dsw-alias-brand-primary);
  filter: brightness(1.06);
}
.tg-button-quiet {
  border-color: transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
.tg-button-compact {
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
}
.tg-button-danger { color: var(--dsw-alias-state-error-primary); }
.tg-page button:focus-visible,
.tg-page input:focus-visible,
.tg-page textarea:focus-visible,
.tg-overview > summary:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}
.tg-card {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent), 0 12px 28px -22px color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
}
.tg-bot-card { padding: 20px; }
.tg-bot-main {
  display: flex;
  align-items: center;
  gap: 14px;
}
.tg-avatar {
  flex: none;
  width: 46px;
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: linear-gradient(140deg, #46b7ea 0%, #1f8ec6 100%);
  color: #fff;
  box-shadow: 0 4px 12px -6px rgba(31, 142, 198, .6);
}
.tg-bot-meta { flex: 1 1 auto; min-width: 0; }
.tg-bot-name {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 16px;
  font-weight: 650;
  line-height: 1.3;
}
.tg-bot-caption {
  margin: 3px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.tg-stats {
  flex: none;
  display: flex;
  gap: 22px;
  padding-left: 8px;
}
.tg-stat { min-width: 44px; text-align: right; }
.tg-stat-value {
  display: block;
  font-size: 18px;
  font-weight: 650;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.tg-stat-label {
  display: block;
  margin-top: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.tg-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.tg-fact { min-width: 0; overflow-wrap: anywhere; }
.tg-fact-label { margin-right: 5px; }
.tg-code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; }
.tg-error-note { margin: 12px 0 0; color: var(--dsw-alias-state-error-primary); font-size: 13px; }
.tg-warn-note { margin: 12px 0 0; color: var(--dsw-alias-state-warn-primary); font-size: 13px; }
.tg-bridge-card { padding: 17px 20px 16px; }
.tg-bridge-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.tg-bridge-title { margin: 0; font-size: 15px; font-weight: 650; line-height: 1.35; }
.tg-bridge-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 27px;
  padding: 3px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.tg-bridge-chip-running {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, var(--dsw-alias-border-l1));
  color: var(--dsw-alias-state-warn-primary);
}
.tg-bridge-card .tg-facts { margin-top: 13px; padding-top: 12px; }
.tg-bridge-empty {
  margin: 13px 0 0;
  padding: 10px 12px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 9px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.tg-bridge-card .tg-field-hint { margin: 11px 0 0; }
.tg-context-grid {
  display: grid;
  grid-template-columns: minmax(0, .8fr) minmax(0, 1.2fr);
  gap: 10px;
  margin-top: 13px;
}
.tg-context-block {
  min-width: 0;
  padding: 11px 13px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
}
.tg-context-label {
  color: var(--dsw-alias-brand-primary);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.35;
}
.tg-context-title {
  margin: 4px 0 0;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.tg-context-meta {
  margin: 3px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.tg-recent-conversation {
  margin-top: 10px;
  padding: 12px 14px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background:
    linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 4%, transparent), transparent 70%),
    var(--dsw-alias-bg-base);
}
.tg-recent-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.tg-recent-label {
  color: var(--dsw-alias-brand-primary);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.35;
  letter-spacing: .02em;
}
.tg-recent-note {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.45;
}
.tg-recent-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}
.tg-recent-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
}
.tg-recent-item-assistant { align-items: flex-start; }
.tg-recent-item-user { align-items: flex-end; }
.tg-recent-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0 3px;
}
.tg-recent-item-user .tg-recent-meta { flex-direction: row-reverse; }
.tg-recent-role {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 38px;
  min-height: 20px;
  padding: 1px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.35;
  white-space: nowrap;
}
.tg-recent-item-user .tg-recent-role {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, var(--dsw-alias-border-l1));
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-brand-primary);
}
.tg-recent-time {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.tg-recent-bubble {
  max-width: min(88%, 720px);
  padding: 8px 11px 9px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  box-shadow: 0 1px 1px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
}
.tg-recent-item-assistant .tg-recent-bubble {
  border-top-left-radius: 4px;
}
.tg-recent-item-user .tg-recent-bubble {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 26%, var(--dsw-alias-border-l1));
  border-top-right-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-base));
}
.tg-context-strip {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 20px 9px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.4;
}
.tg-context-strip-side {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
.tg-context-strip-side-dsh { flex: 1 1 auto; }
.tg-context-strip-label {
  flex: none;
  color: var(--tg-chat-ink);
  font-size: 11px;
  font-weight: 650;
}
.tg-context-strip-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
  font-weight: 550;
}
.tg-context-strip-meta {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.tg-context-strip-arrow { flex: none; color: var(--dsw-alias-label-tertiary); }
.tg-context-strip-empty {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tg-chat-card {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 380px;
  --tg-chat-accent: #2b9bd7;
  --tg-chat-ink: color-mix(in srgb, var(--tg-chat-accent) 62%, var(--dsw-alias-label-primary));
  --tg-chat-room: color-mix(in srgb, var(--tg-chat-accent) 8%, var(--dsw-alias-bg-base));
  --tg-msg-in-bg: var(--dsw-alias-bg-layer-1);
  --tg-msg-in-border: color-mix(in srgb, var(--tg-chat-accent) 16%, var(--dsw-alias-border-l2));
  --tg-msg-out-bg: color-mix(in srgb, var(--tg-chat-accent) 17%, var(--dsw-alias-bg-base));
  --tg-msg-out-border: color-mix(in srgb, var(--tg-chat-accent) 34%, var(--dsw-alias-border-l1));
  --tg-msg-shadow: color-mix(in srgb, var(--tg-chat-accent) 18%, transparent);
}
.tg-chat-card[data-message-theme="paper"] { --tg-chat-accent: #b4823f; }
.tg-chat-card[data-message-theme="mint"] { --tg-chat-accent: #2a9c7e; }
body[data-ds-dark-theme] .tg-chat-card {
  --tg-msg-in-bg: var(--dsw-alias-bg-layer-2);
  --tg-msg-out-bg: color-mix(in srgb, var(--tg-chat-accent) 25%, var(--dsw-alias-bg-layer-1));
  --tg-msg-out-border: color-mix(in srgb, var(--tg-chat-accent) 44%, var(--dsw-alias-border-l1));
  --tg-msg-shadow: transparent;
}
.tg-chat-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 12px 20px 11px;
}
.tg-chat-heading { min-width: 0; }
.tg-chat-title { margin: 0; font-size: 14px; font-weight: 650; }
.tg-chat-subtitle {
  display: block;
  margin-top: 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.tg-theme-picker { display: flex; align-items: center; gap: 8px; min-width: 0; }
.tg-theme-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .02em;
  white-space: nowrap;
}
.tg-theme-options {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
}
.tg-theme-option {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  padding: 2px 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.tg-theme-option:hover { color: var(--dsw-alias-label-primary); }
.tg-theme-option-active {
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
}
.tg-theme-swatch {
  flex: none;
  width: 9px;
  height: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
}
.tg-theme-swatch-classic { background: #2b9bd7; }
.tg-theme-swatch-paper { background: #b4823f; }
.tg-theme-swatch-mint { background: #2a9c7e; }
.tg-messages {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 18px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background-color: var(--tg-chat-room);
  background-image: radial-gradient(color-mix(in srgb, var(--tg-chat-accent) 22%, transparent) 1px, transparent 1.2px);
  background-size: 18px 18px;
  background-attachment: local;
  overscroll-behavior: contain;
}
.tg-empty {
  margin: auto;
  max-width: 390px;
  padding: 24px 8px;
  text-align: center;
}
.tg-empty-icon {
  width: 42px;
  height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 50%;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
}
.tg-empty-title { margin: 0; font-size: 14px; font-weight: 600; }
.tg-empty-text {
  margin: 5px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.tg-day-divider {
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 5px 0;
}
.tg-day-divider > span {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 2px 10px;
  border: 1px solid color-mix(in srgb, var(--tg-chat-accent) 18%, var(--dsw-alias-border-l1));
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 82%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 600;
  backdrop-filter: blur(4px);
}
.tg-message {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: min(88%, 640px);
}
.tg-message-in { align-self: flex-start; }
.tg-message-out { align-self: flex-end; flex-direction: row-reverse; }
.tg-message-grouped { margin-top: -1px; }
.tg-message-avatar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid color-mix(in srgb, var(--tg-chat-accent) 28%, var(--dsw-alias-border-l1));
  border-radius: 50%;
  background: color-mix(in srgb, var(--tg-chat-accent) 16%, var(--dsw-alias-bg-layer-1));
  color: var(--tg-chat-ink);
  font-size: 12px;
  font-weight: 650;
  line-height: 1;
  user-select: none;
}
.tg-message-avatar-bot {
  border-color: transparent;
  background: linear-gradient(140deg, #45b7ea, #1f8ec6);
  color: #fff;
}
.tg-message-grouped .tg-message-avatar { visibility: hidden; }
.tg-message-body { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
.tg-message-out .tg-message-body { align-items: flex-end; }
.tg-message-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 6px;
  padding: 0 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.3;
}
.tg-message-author { color: var(--dsw-alias-label-secondary); font-weight: 650; }
.tg-message-handle, .tg-message-time { color: var(--dsw-alias-label-tertiary); }
.tg-message-time { font-variant-numeric: tabular-nums; }
.tg-bubble {
  padding: 9px 13px;
  border: 1px solid var(--tg-msg-in-border);
  border-radius: 15px;
  border-top-left-radius: 5px;
  background: var(--tg-msg-in-bg);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  box-shadow: 0 1px 1px var(--tg-msg-shadow);
}
.tg-message-out .tg-bubble {
  border-color: var(--tg-msg-out-border);
  border-top-left-radius: 15px;
  border-top-right-radius: 5px;
  background: var(--tg-msg-out-bg);
}
.tg-bubble-unsupported { color: var(--dsw-alias-label-secondary); font-style: italic; }
.tg-composer { flex: none; padding: 12px 20px 15px; }
.tg-textarea {
  display: block;
  width: 100%;
  min-height: 64px;
  max-height: 220px;
  resize: vertical;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 1.5;
}
.tg-textarea::placeholder, .tg-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: .78; }
.tg-textarea:focus, .tg-input:focus { border-color: var(--dsw-alias-brand-primary); }
.tg-composer-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-top: 8px;
}
.tg-hint {
  flex: 1 1 190px;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.tg-count {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.tg-count-over { color: var(--dsw-alias-state-error-primary); }
.tg-setup-card { padding: 22px; }
.tg-setup-icon {
  width: 42px;
  height: 42px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 13px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 50%;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-brand-primary);
}
.tg-card-title { margin: 0; font-size: 17px; font-weight: 650; }
.tg-card-text {
  max-width: 680px;
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.tg-form { margin-top: 17px; }
.tg-field-label {
  display: block;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
}
.tg-input-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
}
.tg-token-field {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 6px;
}
.tg-token-field .tg-input { flex: 1 1 auto; }
.tg-reveal {
  flex: none;
  min-width: 56px;
  padding-inline: 10px;
}
.tg-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 38px;
  padding: 8px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.tg-field-hint {
  margin: 7px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.tg-overview {
  position: relative;
  flex: none;
  padding: 0;
  overflow: visible;
}
.tg-overview > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 18px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow:
    0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent),
    0 12px 28px -22px color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  list-style: none;
}
.tg-overview > summary::-webkit-details-marker { display: none; }
.tg-overview > summary:hover { color: var(--dsw-alias-label-primary); }
.tg-overview > summary:focus-visible { outline-offset: 2px; }
.tg-overview-label {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.tg-overview-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  transition: transform .15s ease;
}
.tg-overview-chevron::before {
  content: '';
  width: 6px;
  height: 6px;
  margin-left: -2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
}
.tg-overview[open] .tg-overview-chevron { transform: rotate(90deg); }
.tg-overview-close { display: none; }
.tg-overview[open] .tg-overview-open { display: none; }
.tg-overview[open] .tg-overview-close { display: inline; }
.tg-overview-meta {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: 500;
}
.tg-overview[open] > summary {
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px 16px 0 0;
}
.tg-overview-body {
  position: absolute;
  top: 100%;
  right: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1);
  border-top: 0;
  border-radius: 0 0 16px 16px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow:
    0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent),
    0 18px 32px -24px color-mix(in srgb, var(--dsw-alias-label-primary) 34%, transparent);
}
.tg-overview-body > section + section,
.tg-overview-body > .tg-security { border-top: 1px solid var(--dsw-alias-border-l1); }
.tg-security { padding: 17px 20px 19px; }
.tg-security-title { margin: 0; font-size: 15px; font-weight: 650; line-height: 1.35; }
.tg-security .tg-note-list { margin-top: 11px; }
.tg-danger-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
  padding-top: 15px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.tg-toast-layer {
  position: sticky;
  top: calc(var(--dsh-frame-top-clearance, 0px) + 12px);
  z-index: 20;
  height: 0;
  margin-block: -6px;
  display: flex;
  flex-direction: column;
  pointer-events: none;
}
.tg-toast-layer > .tg-alert {
  pointer-events: auto;
  background: var(--dsw-alias-bg-overlay);
  box-shadow: 0 8px 24px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
}
.tg-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 13px;
  line-height: 1.45;
}
.tg-alert-text { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.tg-alert-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, var(--dsw-alias-border-l1)); }
.tg-alert-error .tg-alert-text { color: var(--dsw-alias-state-error-primary); }
.tg-alert-success { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, var(--dsw-alias-border-l1)); }
.tg-alert-success .tg-alert-text { color: var(--dsw-alias-state-success-primary); }
.tg-icon-button {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 20px;
  line-height: 22px;
  cursor: pointer;
}
.tg-icon-button:hover { background: var(--dsw-alias-bg-layer-2); }
.tg-state-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 24px;
  color: var(--dsw-alias-label-secondary);
}
.tg-spinner {
  width: 18px;
  height: 18px;
  flex: none;
  border: 2px solid var(--dsw-alias-border-l2);
  border-top-color: var(--dsw-alias-brand-primary);
  border-radius: 50%;
  animation: tg-spin .8s linear infinite;
}
.tg-state-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 14px; font-weight: 600; }
.tg-state-text { margin: 4px 0 0; font-size: 12px; }
.tg-state-actions { margin-top: 12px; }
.tg-note-list { margin: 0 0 17px; padding: 0; list-style: none; }
.tg-note-list li {
  display: flex;
  gap: 8px;
  margin: 0 0 7px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.tg-note-list li::before {
  content: '';
  flex: none;
  width: 5px;
  height: 5px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-label-secondary);
  opacity: .65;
}
.tg-kicker, .tg-stat-label, .tg-message-meta, .tg-hint, .tg-count { font-size: 12px; }
.tg-message-time, .tg-message-handle { font-size: 11px; }
.tg-stat-value { min-width: 0; overflow-wrap: anywhere; }
@keyframes tg-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .tg-page { padding-top: calc(var(--dsh-frame-top-clearance, 0px) + 12px); padding-bottom: 16px; }
  .tg-shell { gap: 10px; }
  .tg-header { gap: 8px 10px; }
  .tg-heading { flex-basis: 170px; gap: 7px; }
  .tg-title { font-size: 19px; }
  .tg-title-mark { width: 28px; height: 28px; }
  .tg-handle { display: none; }
  .tg-header-actions { justify-content: flex-start; }
  .tg-chat-card { min-height: 340px; }
  .tg-bot-card { padding: 16px; }
  .tg-bridge-card { padding: 15px 16px 14px; }
  .tg-context-grid { grid-template-columns: 1fr; }
  .tg-context-strip { flex-wrap: wrap; gap: 1px 6px; padding: 7px 16px 8px; }
  .tg-context-strip-side { flex: 1 1 100%; }
  .tg-context-strip-meta { margin-left: auto; }
  .tg-context-strip-arrow { display: none; }
  .tg-bot-main { align-items: flex-start; flex-wrap: wrap; }
  .tg-stats { width: 100%; justify-content: space-between; padding: 13px 0 0; border-top: 1px solid var(--dsw-alias-border-l1); }
  .tg-stat { flex: 1 1 0; text-align: left; }
  .tg-chat-head { padding-inline: 16px; align-items: flex-start; }
  .tg-theme-picker { width: 100%; flex-wrap: wrap; }
  .tg-theme-option { min-height: 32px; }
  .tg-messages { padding-inline: 16px; }
  .tg-message-avatar { width: 26px; height: 26px; }
  .tg-composer { padding-inline: 16px; }
  .tg-setup-card { padding: 17px; }
  .tg-input-row { flex-direction: column; }
  .tg-token-field { width: 100%; }
  .tg-input-row > .tg-button { width: 100%; }
  .tg-overview > summary { min-height: 44px; padding: 11px 14px; }
  .tg-overview-meta { display: none; }
  .tg-security { padding: 15px 16px 17px; }
  .tg-message { max-width: 92%; }
  .tg-button { min-height: 44px; }
  .tg-icon-button { width: 36px; height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .tg-spinner { animation: none; }
  .tg-button, .tg-theme-option, .tg-overview-chevron { transition: none; }
}
`

    class ApiError extends Error {
      constructor(message, code, status, network = false) {
        super(message)
        this.name = 'ApiError'
        this.code = code || ''
        this.status = status
        this.network = network
      }
    }

    async function apiRequest(path, options = {}) {
      let response
      try {
        response = await fetch(`${API_PREFIX}${path}`, {
          cache: 'no-store',
          ...options,
          headers: {
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
            ...(options.headers || {}),
          },
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw new ApiError('', 'network', 0, true)
      }
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok) {
        throw new ApiError(
          typeof data?.error === 'string' ? data.error : '',
          typeof data?.code === 'string' ? data.code : '',
          response.status,
        )
      }
      if (!data || typeof data !== 'object') throw new ApiError('', 'invalid_response', response.status)
      return data
    }

    function formatWhen(value, includeDate = false) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const options = includeDate
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' }
      try {
        return new Intl.DateTimeFormat(undefined, options).format(date)
      } catch {
        return includeDate ? date.toLocaleString() : date.toLocaleTimeString()
      }
    }

    function formatMessageWhen(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return formatWhen(value, date.toDateString() !== new Date().toDateString())
    }

    function readMessageTheme() {
      try {
        const value = window.localStorage.getItem(MESSAGE_THEME_KEY)
        if (MESSAGE_THEMES.includes(value)) return value
      } catch {
        // Storage may be unavailable; keep the default theme for this view.
      }
      return MESSAGE_THEMES[0]
    }

    function messageDayKey(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
    }

    function messageDayLabel(value, tr) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const now = new Date()
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
      const elapsed = Math.round((midnight - day) / 86400000)
      if (elapsed === 0) return tr('today')
      if (elapsed === 1) return tr('yesterday')
      try {
        return new Intl.DateTimeFormat(undefined, {
          year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
          month: 'long',
          day: 'numeric',
        }).format(date)
      } catch {
        return date.toLocaleDateString()
      }
    }

    function messageInitials(name) {
      const value = String(name || '').trim()
      return value ? value.slice(0, 1).toUpperCase() : '?'
    }

    function isGroupedWith(previous, message) {
      if (!previous || previous.direction !== message.direction) return false
      if ((previous.author || '') !== (message.author || '')) return false
      if (messageDayKey(previous.at) !== messageDayKey(message.at)) return false
      const gap = Number(message.at) - Number(previous.at)
      return gap >= 0 && gap < 3 * 60 * 1000
    }

    function TelegramGlyph({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, focusable: 'false', style: { display: 'block' },
      },
      h('path', { d: 'M21 3 2.8 10.4c-.7.3-.7 1.2 0 1.5l6 2.2 2.2 6c.3.7 1.2.7 1.5 0L21 3Z' }),
      h('path', { d: 'm8.8 14.1 5.7-5.1-2.3 7.8' }),
      )
    }

    function TelegramPanelIcon({ size = 16 }) {
      return h(TelegramGlyph, { size })
    }

    function MessageBubble({ message, tr, grouped, showDay, dayText, botHandle }) {
      const outbound = message.direction === 'out'
      const who = outbound ? tr('authorBot') : (message.author || tr('authorYou'))
      const unsupported = message.kind === 'unsupported'
      const body = unsupported ? tr('unsupportedMessage') : message.text
      const date = new Date(message.at)
      const invalidDate = Number.isNaN(date.getTime())
      return h(React.Fragment, null,
        showDay ? h('div', { className: 'tg-day-divider', role: 'separator' },
          h('span', null, dayText || messageDayLabel(message.at, tr)),
        ) : null,
        h('div', { className: `tg-message tg-message-${outbound ? 'out' : 'in'}${grouped ? ' tg-message-grouped' : ''}` },
          h('div', {
            className: `tg-message-avatar${outbound ? ' tg-message-avatar-bot' : ''}`,
            'aria-hidden': true,
          }, outbound ? h(TelegramGlyph, { size: 15 }) : messageInitials(who)),
          h('div', { className: 'tg-message-body' },
            grouped ? null : h('div', { className: 'tg-message-meta' },
              h('span', { className: 'tg-message-author' }, who),
              !outbound && message.username ? h('span', { className: 'tg-message-handle' }, `@${message.username}`) : null,
              outbound && botHandle ? h('span', { className: 'tg-message-handle' }, botHandle) : null,
              h('time', {
                className: 'tg-message-time',
                dateTime: invalidDate ? undefined : date.toISOString(),
                title: invalidDate ? undefined : date.toLocaleString(),
              }, formatMessageWhen(message.at)),
            ),
            h('div', { className: `tg-bubble${unsupported ? ' tg-bubble-unsupported' : ''}` }, body),
          ),
        ),
      )
    }

    function TelegramPage(props) {
      const translate = typeof props.t === 'function' ? props.t : null
      const tr = (key) => {
        if (translate) {
          try {
            const value = translate(key)
            if (typeof value === 'string' && value !== '') return value
          } catch {
            // Fall through to the bundled Chinese dictionary.
          }
        }
        return zh[key] || key
      }

      const [snapshot, setSnapshot] = useState(null)
      const [loadError, setLoadError] = useState(null)
      const [reloadKey, setReloadKey] = useState(0)
      const [pending, setPending] = useState('')
      const [draft, setDraft] = useState('')
      const [tokenDraft, setTokenDraft] = useState('')
      const [showToken, setShowToken] = useState(false)
      const [toast, setToast] = useState(null)
      const [confirmDisconnect, setConfirmDisconnect] = useState(false)
      const [messageTheme, setMessageTheme] = useState(readMessageTheme)
      const messageListRef = useRef(null)
      const nearBottomRef = useRef(true)

      const applySnapshot = useCallback((next) => {
        if (!next || typeof next.status !== 'string') return
        setSnapshot(previous => {
          if (previous && typeof next.updatedAt === 'number' && typeof previous.updatedAt === 'number'
            && next.updatedAt < previous.updatedAt) return previous
          return next
        })
      }, [])

      useEffect(() => {
        let alive = true
        let timer = null
        let controller = null
        let timeout = null
        let inFlight = false
        let refreshWhenVisible = false
        const hidden = () => typeof document !== 'undefined'
          && (document.visibilityState === 'hidden' || document.hidden === true)
        const cancelTimer = () => {
          if (timer === null) return
          clearTimeout(timer)
          timer = null
        }
        const schedule = (delay) => {
          cancelTimer()
          if (!alive || hidden()) return
          timer = setTimeout(() => {
            timer = null
            void load()
          }, delay)
        }
        const load = async () => {
          if (!alive || inFlight || hidden()) return
          inFlight = true
          controller = new AbortController()
          let timedOut = false
          timeout = setTimeout(() => {
            timedOut = true
            controller.abort()
          }, 10000)
          try {
            const data = await apiRequest('/state', { signal: controller.signal })
            if (!alive) return
            if (typeof data.status !== 'string') throw new ApiError('', 'invalid_response', 500)
            applySnapshot(data)
            setLoadError(null)
          } catch (error) {
            if (!alive) return
            if (error?.name === 'AbortError' && !timedOut) return
            setLoadError(timedOut ? new ApiError('', 'network', 0, true) : error)
          } finally {
            if (timeout !== null) clearTimeout(timeout)
            timeout = null
            inFlight = false
            controller = null
            if (alive && !hidden()) {
              const delay = refreshWhenVisible ? 0 : 2500
              refreshWhenVisible = false
              schedule(delay)
            } else refreshWhenVisible = false
          }
        }
        const onVisibilityChange = () => {
          if (!alive) return
          if (hidden()) {
            cancelTimer()
            return
          }
          if (inFlight) {
            refreshWhenVisible = true
            return
          }
          if (timer === null) schedule(0)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibilityChange)
        }
        void load()
        return () => {
          alive = false
          cancelTimer()
          if (timeout !== null) clearTimeout(timeout)
          timeout = null
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibilityChange)
          }
          controller?.abort()
        }
      }, [reloadKey, applySnapshot])

      useEffect(() => {
        if (!toast || toast.kind !== 'success') return undefined
        const timer = setTimeout(() => setToast(null), 4500)
        return () => clearTimeout(timer)
      }, [toast])

      useEffect(() => {
        try {
          window.localStorage.setItem(MESSAGE_THEME_KEY, messageTheme)
        } catch {
          // Persisting the theme is best effort; the current view still applies it.
        }
      }, [messageTheme])

      useEffect(() => {
        if (!confirmDisconnect) return undefined
        const timer = setTimeout(() => setConfirmDisconnect(false), 5000)
        return () => clearTimeout(timer)
      }, [confirmDisconnect])

      const errorText = (error) => {
        if (!error) return ''
        if (error.network || error.code === 'network') return tr('requestFailed')
        const key = ERROR_KEYS[error.code]
        return key ? tr(key) : (error.message || tr('actionFailed'))
      }

      const lastMessageId = snapshot?.messages?.length
        ? snapshot.messages[snapshot.messages.length - 1].id
        : null
      useEffect(() => {
        const list = messageListRef.current
        if (list && nearBottomRef.current) list.scrollTop = list.scrollHeight
      }, [lastMessageId])

      const status = snapshot?.status || 'starting'
      const statusLabel = tr(STATUS_KEYS[status] || 'statusStarting')
      const tone = status === 'connected' ? 'success'
        : status === 'error' ? 'error'
          : status === 'connecting' || status === 'reconnecting' ? 'warn' : 'idle'
      const ready = Boolean(snapshot?.ready)
      const hasRecipient = Boolean(snapshot?.defaultChatId)
      const canSend = Boolean(snapshot?.tokenConfigured && hasRecipient && draft.trim() !== '' && pending === '')
      const tokenConfigured = Boolean(snapshot?.tokenConfigured)
      const maxLength = snapshot?.maxMessageLength || 4096
      const lastStateError = snapshot?.lastErrorCode
        ? (ERROR_KEYS[snapshot.lastErrorCode] ? tr(ERROR_KEYS[snapshot.lastErrorCode]) : (snapshot.lastError || tr('actionFailed')))
        : (snapshot?.lastError || '')

      const handleSend = async () => {
        const originalDraft = draft
        const text = originalDraft.trim()
        if (!text || pending) return
        setPending('send')
        setToast(null)
        try {
          const data = await apiRequest('/send', { method: 'POST', body: JSON.stringify({ text }) })
          nearBottomRef.current = true
          applySnapshot(data.state)
          setDraft(current => current === originalDraft ? '' : current)
          setToast({ kind: 'success', key: 'toastSent' })
        } catch (error) {
          if (error?.name !== 'AbortError') setToast({ kind: 'error', error })
        } finally {
          setPending('')
        }
      }

      const handleRefresh = async () => {
        if (pending) return
        setPending('refresh')
        setToast(null)
        try {
          const data = await apiRequest('/refresh', { method: 'POST', body: '{}' })
          applySnapshot(data.state)
          setToast({ kind: 'success', key: 'toastRefreshed' })
        } catch (error) {
          if (error?.name !== 'AbortError') {
            setToast({ kind: 'error', error })
            setReloadKey(value => value + 1)
          }
        } finally {
          setPending('')
        }
      }

      const handleTokenSave = async (event) => {
        event?.preventDefault()
        const value = tokenDraft.trim()
        if (!value || pending) return
        setPending('token')
        setToast(null)
        try {
          const data = await apiRequest('/token', { method: 'POST', body: JSON.stringify({ token: value }) })
          applySnapshot(data.state)
          setTokenDraft('')
          setShowToken(false)
          setConfirmDisconnect(false)
          setToast({ kind: 'success', key: 'toastSaved' })
        } catch (error) {
          if (error?.name !== 'AbortError') setToast({ kind: 'error', error })
        } finally {
          setPending('')
        }
      }

      const handleDisconnect = async () => {
        if (!confirmDisconnect) {
          setConfirmDisconnect(true)
          return
        }
        if (pending) return
        setPending('disconnect')
        setToast(null)
        try {
          const data = await apiRequest('/disconnect', { method: 'POST', body: '{}' })
          applySnapshot(data.state)
          setConfirmDisconnect(false)
          setTokenDraft('')
          setShowToken(false)
          setToast({ kind: 'success', key: 'toastDisconnected' })
        } catch (error) {
          if (error?.name !== 'AbortError') setToast({ kind: 'error', error })
        } finally {
          setPending('')
        }
      }

      const toastText = toast
        ? (toast.kind === 'success' ? tr(toast.key) : errorText(toast.error))
        : ''
      const loadErrorText = loadError ? errorText(loadError) : ''
      const loading = !ready

      const tokenFormId = tokenConfigured ? 'tg-token-details' : 'tg-token-setup'
      const tokenHintId = `${tokenFormId}-hint`
      const tokenField = (id, name, describedBy) => h('div', {
        className: 'tg-token-field',
        onBlur: event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setShowToken(false)
        },
      },
        h('input', {
          id,
          className: 'tg-input',
          type: showToken ? 'text' : 'password',
          name,
          value: tokenDraft,
          placeholder: tr('tokenPlaceholder'),
          autoComplete: 'off',
          autoCapitalize: 'none',
          autoCorrect: 'off',
          spellCheck: false,
          'aria-describedby': describedBy,
          disabled: pending === 'token',
          onChange: event => setTokenDraft(event.target.value),
        }),
        h('button', {
          type: 'button',
          className: 'tg-button tg-button-quiet tg-reveal',
          'aria-pressed': showToken ? 'true' : 'false',
          'aria-label': tr(showToken ? 'hideTokenLabel' : 'showTokenLabel'),
          disabled: pending === 'token',
          onClick: () => setShowToken(value => !value),
        }, tr(showToken ? 'hideToken' : 'showToken')),
      )
      const tokenButton = h('button', {
        type: 'submit',
        className: 'tg-button tg-button-primary',
        disabled: pending !== '' || tokenDraft.trim() === '',
        'aria-busy': pending === 'token' ? 'true' : undefined,
      }, pending === 'token' ? tr('savingToken') : tr('saveToken'))
      const tokenForm = h('form', { className: 'tg-form', onSubmit: handleTokenSave },
        h('label', { className: 'tg-field-label', htmlFor: tokenFormId }, tr('tokenLabel')),
        h('div', { className: 'tg-input-row' }, tokenField(tokenFormId, 'telegram-bot-token', tokenHintId), tokenButton),
        h('p', { className: 'tg-field-hint', id: tokenHintId }, tokenConfigured ? tr('changeTokenHint') : tr('tokenHint')),
      )

      const header = h('header', { className: 'tg-header' },
        h('div', { className: 'tg-heading' },
          h('span', { className: 'tg-title-mark', 'aria-hidden': true }, h(TelegramGlyph, { size: 18 })),
          h('h1', { className: 'tg-title' }, tr('title')),
          snapshot?.bot?.username ? h('span', {
            className: 'tg-handle',
            title: `@${snapshot.bot.username}`,
          }, `@${snapshot.bot.username}`) : null,
        ),
        h('div', { className: 'tg-header-actions' },
          h('span', { className: `tg-status tg-status-${tone}`, role: 'status' },
            h('span', { className: 'tg-status-dot', 'aria-hidden': true }),
            statusLabel,
          ),
          snapshot?.tokenConfigured ? h('button', {
            type: 'button',
            className: 'tg-button tg-button-quiet tg-button-compact',
            disabled: pending !== '',
            'aria-busy': pending === 'refresh' ? 'true' : undefined,
            onClick: handleRefresh,
          }, pending === 'refresh' ? tr('refreshing') : tr('refresh')) : null,
        ),
      )

      const toastAlert = toast ? h('div', {
        className: `tg-alert tg-alert-${toast.kind === 'success' ? 'success' : 'error'}`,
        role: toast.kind === 'success' ? 'status' : 'alert',
      },
      h('div', { className: 'tg-alert-text' }, toastText),
      h('button', {
        type: 'button', className: 'tg-icon-button', 'aria-label': tr('dismiss'), onClick: () => setToast(null),
      }, '×'),
      ) : null

      const content = []
      content.push(header)
      if (toastAlert) content.push(h('div', { key: 'toast', className: 'tg-toast-layer' }, toastAlert))

      if (loading) {
        content.push(h('section', { key: 'loading', className: 'tg-card tg-state-card', 'aria-busy': 'true' },
          loadError ? null : h('span', { className: 'tg-spinner', 'aria-hidden': true }),
          h('div', null,
            h('p', { className: 'tg-state-title' }, loadError ? (loadErrorText || tr('loadFailed')) : tr('loading')),
            loadError
              ? h(React.Fragment, null,
                h('p', { className: 'tg-state-text' }, tr('loadFailedHint')),
                h('div', { className: 'tg-state-actions' },
                  h('button', { type: 'button', className: 'tg-button', onClick: () => setReloadKey(value => value + 1) }, tr('retry')),
                ),
              )
              : null,
          ),
        ))
      } else if (!tokenConfigured) {
        content.push(h('section', { key: 'setup', className: 'tg-card tg-setup-card' },
          h('div', { className: 'tg-setup-icon' }, h(TelegramGlyph, { size: 22 })),
          h('h2', { className: 'tg-card-title' }, tr('setupTitle')),
          h('p', { className: 'tg-card-text' }, tr('setupText')),
          snapshot?.lastError ? h('p', { className: 'tg-error-note', role: 'alert' }, lastStateError) : null,
          tokenForm,
        ))
      } else {
        if (loadError) {
          content.push(h('div', { key: 'load-error', className: 'tg-alert tg-alert-error', role: 'alert' },
            h('div', { className: 'tg-alert-text' }, loadErrorText),
            h('button', { type: 'button', className: 'tg-button tg-button-quiet', onClick: () => setReloadKey(value => value + 1) }, tr('retry')),
          ))
        }
        const bot = snapshot.bot
        const botCard = h('section', { key: 'bot', className: 'tg-bot-card' },
          h('div', { className: 'tg-bot-main' },
            h('div', { className: 'tg-avatar' }, h(TelegramGlyph, { size: 25 })),
            h('div', { className: 'tg-bot-meta' },
              h('h2', { className: 'tg-bot-name' }, bot?.firstName || tr('botFallbackName')),
              h('p', { className: 'tg-bot-caption' }, bot?.username ? `@${bot.username}` : tr('connectingNote')),
            ),
            h('div', { className: 'tg-stats' },
              h('div', { className: 'tg-stat' },
                h('span', { className: 'tg-stat-value' }, String(snapshot.stats?.received ?? 0)),
                h('span', { className: 'tg-stat-label' }, tr('receivedStat')),
              ),
              h('div', { className: 'tg-stat' },
                h('span', { className: 'tg-stat-value' }, String(snapshot.stats?.sent ?? 0)),
                h('span', { className: 'tg-stat-label' }, tr('sentStat')),
              ),
              h('div', { className: 'tg-stat' },
                h('span', { className: 'tg-stat-value' }, String(snapshot.stats?.ignored ?? 0)),
                h('span', { className: 'tg-stat-label' }, tr('ignoredStat')),
              ),
            ),
          ),
          h('div', { className: 'tg-facts' },
            h('span', { className: 'tg-fact' },
              h('span', { className: 'tg-fact-label' }, tr('targetLabel')),
              h('code', { className: 'tg-code' }, snapshot.defaultChatId || '—'),
            ),
            h('span', { className: 'tg-fact' },
              h('span', { className: 'tg-fact-label' }, tr('allowlistLabel')),
              snapshot.allowedUserIds?.length ? snapshot.allowedUserIds.join(', ') : '—',
            ),
            h('span', { className: 'tg-fact' },
              h('span', { className: 'tg-fact-label' }, tr('lastSync')),
              snapshot.lastSyncAt ? formatWhen(snapshot.lastSyncAt, true) : tr('neverSynced'),
            ),
          ),
          (status === 'error' || status === 'reconnecting') && lastStateError
            ? h('p', { className: 'tg-error-note', role: 'alert' }, lastStateError)
            : null,
        )
        const bridgeInfo = snapshot.bridge || null
        const bridgeWorkspace = bridgeInfo?.workspace || null
        const bridgeSession = bridgeInfo?.session || null
        const bridgeSelected = Boolean(bridgeWorkspace && bridgeSession)
        const bridgeRunning = Boolean(bridgeSession?.running || bridgeInfo?.active)
        const bridgePending = Number(bridgeInfo?.totalPending) || 0
        const bridgeStatusText = `${bridgeRunning ? tr('bridgeRunning') : tr('bridgeIdle')}${bridgePending > 0 ? ` · ${tr('bridgeQueued')} ${bridgePending}` : ''}`
        const bridgeRecent = bridgeSelected ? bridgeInfo?.recent || null : null
        const bridgeRecentMessages = Array.isArray(bridgeRecent?.messages)
          ? bridgeRecent.messages.filter(message => message && typeof message.text === 'string' && message.text !== '')
          : []
        const bridgeRecentNotice = !bridgeSelected ? null
          : !bridgeRecent || bridgeRecent.loading ? tr('bridgeRecentLoading')
            : bridgeRecent.error
              ? (bridgeRecentMessages.length ? tr('bridgeRecentStale') : tr('bridgeRecentError'))
              : bridgeRecentMessages.length === 0 ? tr('bridgeRecentEmpty') : null
        const bridgeRecentSection = bridgeSelected
          ? h('div', {
              className: 'tg-recent-conversation',
              role: 'group',
              'aria-label': tr('bridgeRecent'),
            },
            h('div', { className: 'tg-recent-head' },
              h('span', { className: 'tg-recent-label' }, tr('bridgeRecent')),
            ),
            bridgeRecentNotice ? h('p', { className: 'tg-recent-note' }, bridgeRecentNotice) : null,
            bridgeRecentMessages.length
              ? h('ol', { className: 'tg-recent-list' },
                  bridgeRecentMessages.map((message, index) => {
                    const role = message.role === 'assistant' ? 'assistant' : 'user'
                    const timestamp = Number(message.at)
                    const date = Number.isFinite(timestamp) ? new Date(timestamp) : null
                    const validTime = Boolean(date && !Number.isNaN(date.getTime()))
                    const when = validTime ? formatMessageWhen(timestamp) : ''
                    return h('li', {
                      key: `${message.at ?? 'recent'}:${index}`,
                      className: `tg-recent-item tg-recent-item-${role}`,
                    },
                      h('div', { className: 'tg-recent-meta' },
                        h('span', { className: 'tg-recent-role' },
                          role === 'assistant' ? tr('bridgeRecentAssistant') : tr('bridgeRecentUser')),
                        when
                          ? h('time', {
                              className: 'tg-recent-time',
                              dateTime: date.toISOString(),
                            }, when)
                          : null,
                      ),
                      h('div', { className: 'tg-recent-bubble' }, message.text),
                    )
                  }),
                )
              : null,
          )
          : null
        const bridgeCard = h('section', { key: 'bridge', className: 'tg-bridge-card' },
          h('div', { className: 'tg-bridge-head' },
            h('div', null,
              h('h2', { className: 'tg-bridge-title' }, tr('bridgeTitle')),
              h('p', { className: 'tg-card-text' }, tr('bridgeDescription')),
            ),
            bridgeSelected
              ? h('span', { className: `tg-bridge-chip${bridgeRunning ? ' tg-bridge-chip-running' : ''}` },
                bridgeRunning ? tr('bridgeRunning') : tr('bridgeIdle'))
              : null,
          ),
          bridgeSelected
            ? h('div', { className: 'tg-context-grid' },
              h('div', { className: 'tg-context-block' },
                h('div', { className: 'tg-context-label' }, tr('bridgeTelegramContext')),
                h('div', { className: 'tg-context-title' }, tr('bridgeTelegramPrivate')),
                h('div', { className: 'tg-context-meta' }, `${tr('bridgeChatId')}: ${snapshot.defaultChatId || '—'}`),
              ),
              h('div', { className: 'tg-context-block' },
                h('div', { className: 'tg-context-label' }, tr('bridgeDshContext')),
                h('div', { className: 'tg-context-title' }, bridgeSession.title),
                h('div', { className: 'tg-context-meta' }, `${tr('bridgeWorkspace')}: ${bridgeWorkspace.title}`),
                bridgeWorkspace.path ? h('div', { className: 'tg-context-meta' }, bridgeWorkspace.path) : null,
                h('div', { className: 'tg-context-meta' }, `${tr('bridgeStatus')}: ${bridgeStatusText}`),
              ),
            )
            : h('p', { className: 'tg-bridge-empty' }, tr('bridgeNoSelection')),
          bridgeRecentSection,
          h('p', { className: 'tg-field-hint' }, tr('bridgeCommands')),
          h('p', { className: 'tg-field-hint' }, tr('bridgeComposerNote')),
        )

        if (!hasRecipient) {
          content.push(h('section', { key: 'no-recipient', className: 'tg-alert tg-alert-error', role: 'alert' },
            h('div', { className: 'tg-alert-text' },
              h('strong', null, tr('noRecipientTitle')),
              h('div', null, tr('noRecipientText')),
            ),
          ))
        }

        const themePicker = h('div', {
          className: 'tg-theme-picker',
          role: 'group',
          'aria-label': tr('messageTheme'),
        },
          h('span', { className: 'tg-theme-label' }, tr('messageTheme')),
          h('div', { className: 'tg-theme-options' },
            MESSAGE_THEMES.map(theme => h('button', {
              key: theme,
              type: 'button',
              className: `tg-theme-option${messageTheme === theme ? ' tg-theme-option-active' : ''}`,
              'aria-pressed': messageTheme === theme ? 'true' : 'false',
              onClick: () => setMessageTheme(theme),
            },
            h('span', { className: `tg-theme-swatch tg-theme-swatch-${theme}`, 'aria-hidden': true }),
            tr(MESSAGE_THEME_KEYS[theme]),
            )),
          ),
        )

        const contextStrip = h('div', {
          className: 'tg-context-strip',
          role: 'group',
          'aria-label': tr('contextStripAria'),
        },
          bridgeSelected
            ? h(React.Fragment, null,
              h('span', { className: 'tg-context-strip-side' },
                h('span', { className: 'tg-context-strip-label' }, tr('bridgeTelegramContext')),
                h('span', { className: 'tg-context-strip-value' }, tr('bridgeTelegramPrivate')),
              ),
              h('span', { className: 'tg-context-strip-arrow', 'aria-hidden': true }, '→'),
              h('span', { className: 'tg-context-strip-side tg-context-strip-side-dsh' },
                h('span', { className: 'tg-context-strip-label' }, tr('bridgeDshContext')),
                h('span', { className: 'tg-context-strip-value', title: bridgeSession.title }, bridgeSession.title),
                h('span', { className: 'tg-context-strip-meta' }, `${bridgeWorkspace.title} · ${bridgeStatusText}`),
              ),
            )
            : h('span', { className: 'tg-context-strip-empty' }, tr('bridgeNoSelectionShort')),
        )

        content.push(h('section', {
          key: 'chat',
          className: 'tg-card tg-chat-card',
          'data-message-theme': messageTheme,
        },
          h('div', { className: 'tg-chat-head' },
            h('div', { className: 'tg-chat-heading' },
              h('h2', { className: 'tg-chat-title' }, tr('chatTitle')),
              h('span', { className: 'tg-chat-subtitle' }, tr('chatSubtitle')),
            ),
            themePicker,
          ),
          contextStrip,
          h('div', {
            className: 'tg-messages', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', ref: messageListRef,
            onScroll: event => {
              const list = event.currentTarget
              nearBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80
            },
          },
          snapshot.messages?.length
            ? snapshot.messages.map((message, index, list) => h(MessageBubble, {
              key: message.id,
              message,
              tr,
              grouped: isGroupedWith(list[index - 1], message),
              showDay: index === 0 || messageDayKey(message.at) !== messageDayKey(list[index - 1].at),
              dayText: messageDayLabel(message.at, tr),
              botHandle: snapshot.bot?.username ? `@${snapshot.bot.username}` : null,
            }))
            : h('div', { className: 'tg-empty' },
              h('div', { className: 'tg-empty-icon' }, h(TelegramGlyph, { size: 20 })),
              h('p', { className: 'tg-empty-title' }, tr('emptyTitle')),
              h('p', { className: 'tg-empty-text' }, tr('emptyText')),
            ),
          ),
          h('form', {
            className: 'tg-composer',
            onSubmit: event => { event.preventDefault(); void handleSend() },
          },
          h('textarea', {
            className: 'tg-textarea',
            'aria-label': tr('inputLabel'),
            'aria-describedby': 'tg-send-hint tg-char-count',
            placeholder: hasRecipient ? tr('messagePlaceholder') : tr('composerDisabled'),
            value: draft,
            maxLength: maxLength,
            rows: 2,
            disabled: !hasRecipient,
            onChange: event => setDraft(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent?.isComposing) {
                event.preventDefault()
                void handleSend()
              }
            },
          }),
          h('div', { className: 'tg-composer-foot' },
            h('span', { className: 'tg-hint', id: 'tg-send-hint' }, hasRecipient ? tr('sendHint') : tr('composerDisabled')),
            h('span', { className: 'tg-count', id: 'tg-char-count' }, `${draft.length} / ${maxLength}`),
            h('button', {
              type: 'submit', className: 'tg-button tg-button-primary', disabled: !canSend,
              'aria-busy': pending === 'send' ? 'true' : undefined,
            }, pending === 'send' ? tr('sending') : tr('send')),
          ),
          ),
        ))

        content.push(h('details', {
          key: 'overview',
          className: 'tg-overview',
          onToggle: event => {
            const details = event.currentTarget
            if (!details.open) {
              setShowToken(false)
              setConfirmDisconnect(false)
              return
            }
            const revealBody = () => {
              details.querySelector('.tg-overview-body')?.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
              })
            }
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(revealBody)
            else revealBody()
          },
        },
          h('summary', { title: tr('overviewToggleAria') },
            h('span', { className: 'tg-overview-label' },
              h('span', { className: 'tg-overview-chevron', 'aria-hidden': true }),
              h('span', { className: 'tg-overview-open' }, tr('overviewShow')),
              h('span', { className: 'tg-overview-close' }, tr('overviewHide')),
            ),
            h('span', { className: 'tg-overview-meta' }, bot?.username ? `@${bot.username}` : ''),
          ),
          h('div', { className: 'tg-overview-body' },
            botCard,
            bridgeCard,
            h('section', { key: 'security', className: 'tg-security' },
              h('h2', { className: 'tg-security-title' }, tr('detailsTitle')),
              h('ul', { className: 'tg-note-list' },
                h('li', null, tr('tokenHint')),
                h('li', null, tr('securityNote')),
              ),
              h('form', { className: 'tg-form', onSubmit: handleTokenSave },
                h('label', { className: 'tg-field-label', htmlFor: 'tg-token-details' }, tr('changeTokenLabel')),
                h('div', { className: 'tg-input-row' },
                  tokenField('tg-token-details', 'telegram-bot-token-update', 'tg-token-change-hint'),
                  h('button', {
                    type: 'submit', className: 'tg-button tg-button-primary',
                    disabled: pending !== '' || tokenDraft.trim() === '',
                    'aria-busy': pending === 'token' ? 'true' : undefined,
                  }, pending === 'token' ? tr('savingToken') : tr('saveToken')),
                ),
                h('p', { className: 'tg-field-hint', id: 'tg-token-change-hint' }, tr('changeTokenHint')),
              ),
              h('div', { className: 'tg-danger-row' },
                h('button', {
                  type: 'button',
                  className: 'tg-button tg-button-quiet tg-button-danger',
                  disabled: pending !== '',
                  'aria-busy': pending === 'disconnect' ? 'true' : undefined,
                  onClick: handleDisconnect,
                }, pending === 'disconnect' ? tr('disconnecting') : confirmDisconnect ? tr('confirmDisconnect') : tr('disconnect')),
                confirmDisconnect ? h('button', {
                  type: 'button', className: 'tg-button tg-button-quiet', disabled: pending !== '',
                  onClick: () => setConfirmDisconnect(false),
                }, tr('cancel')) : null,
              ),
            ),
          ),
        ))
      }

      return h(React.Fragment, null,
        h('style', { key: 'tg-styles' }, STYLES),
        h('div', { className: 'tg-page' },
          h('div', { className: 'tg-shell' }, ...content),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'telegram: dictionaries')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, TelegramPage)), 'telegram: main panel')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          label: () => ctx.locale.bind(NS)('panel'),
          locale: NS,
        }, TelegramPanelIcon)), 'telegram: sidebar entry')
      },
    }
  },
})
