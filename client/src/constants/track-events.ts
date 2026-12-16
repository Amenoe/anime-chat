/**
 * 埋点事件中文名映射（仅用于看板展示，新增埋点须同步此处）。
 * 未收录的事件原样返回原始代号，便于立刻发现缺失映射。
 */

/** 路由名 → 页面中文名。键与 `router/index.ts` 的 `name` 一致 */
const PAGE_LABELS: Record<string, string> = {
  Home: '首页',
  Search: '搜索页',
  Ai: '番剧助手',
  Rooms: '放映大厅',
  Vod: '点播室',
  VodRoom: '点播室房间',
  User: '个人中心',
  Admin: '管理看板',
  Detail: '番剧详情',
  Room: '放映室',
}

/** 事件名 → 中文名 */
const EVENT_LABELS: Record<string, string> = {
  // ── 通用 ──────────────────────────────────────────
  // page.view 的文案由 PAGE_LABELS 拼出来，见 eventLabel()
  'page.view': '页面访问',

  // ── 番剧助手 ───────────────────────────────────────
  'ai.chat': 'AI 对话请求',
  'ai.send.click': 'AI 发送提问',
  'ai.done': 'AI 回答完成',
  'ai.error': 'AI 回答失败',
  'ai.fab.open': '打开悬浮助手',
  'ai.fab.new': '悬浮助手新建对话',
  'ai.fab.expand': '悬浮助手展开为完整页',
  'ai.stop': '用户中断回答',
  'ai.suggest.click': '点击示例问题',
  'ai.conversation.new': '新建对话',
  'ai.conversation.open': '打开历史对话',
  'ai.conversation.delete': '删除对话',
  'ai.welcome.view': 'AI 欢迎页曝光',
  'ai.card.click': 'AI 推荐卡片点击',
  'ai.card.watch': 'AI 卡片一键一起看',
  'ai.card.collect': 'AI 卡片快捷追番',

  // ── 放映室 / 追番闭环 ─────────────────────────────
  'room.lobby.join': '放映大厅加入房间',
  'room.collect.change': '放映室内变更追番状态',
  'user.anime.watch': '我的追番一键进放映室',
  'home.recent.watch': '首页最近播放续播',
  'home.recent.collect': '首页最近播放快捷追番',

  // ── 搜索 ──────────────────────────────────────────
  'search.submit': '提交搜索',
  'search.result.click': '搜索结果点击',

  // ── 管理看板 ──────────────────────────────────────
  'admin.range.change': '切换统计区间',
  'admin.refresh': '刷新看板',
  'admin.tab.change': '切换管理分区',

  // ── 管理端 · 用户管理 ─────────────────────────────
  'admin.user.search': '搜索用户',
  'admin.user.page': '用户列表翻页',
  'admin.user.ban': '封禁用户',
  'admin.user.unban': '解封用户',
  'admin.user.role': '修改用户角色',
  'admin.user.password': '重置用户密码',
  'admin.user.delete': '删除用户',
  'admin.audit.refresh': '刷新操作日志',
}

/** 返回事件可读中文名（`page.view` 结合 `page` 拼接，其余查字典并兜底原样返回） */
export function eventLabel(event: string, page?: string | null): string {
  if (event === 'page.view') {
    const name = page ? PAGE_LABELS[page] : ''
    // 页面名认不出来时退回事件本名，别拼出「访问」这种半截文案
    return name ? `${name}访问` : EVENT_LABELS['page.view']
  }
  return EVENT_LABELS[event] ?? event
}

/** 事件是否已有中文映射（看板据此决定要不要把原始代号一起显示出来） */
export function hasEventLabel(event: string): boolean {
  return event in EVENT_LABELS
}
