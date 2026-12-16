export type ChangelogTag = 'feat' | 'perf' | 'fix'

export interface ChangelogItem {
  tag: ChangelogTag
  text: string
}

export interface ChangelogEntry {
  version: string
  date: string
  title: string
  items: ChangelogItem[]
}

export const CHANGELOG_TAG_LABEL: Record<ChangelogTag, string> = {
  feat: '新增',
  perf: '优化',
  fix: '修复',
}

/** 从 v2.0.0 至今的版本更新记录（按时间倒序，新增版本放最前面） */
export const CHANGELOG_LIST: ChangelogEntry[] = [
  {
    version: 'v2.5.1',
    date: '2026-12-16',
    title: '自动选源提速与稳定性优化',
    items: [
      {
        tag: 'perf',
        text: '自动选源升级为多站点并发校验，确认可播后再下发画面，减少切源等待与黑屏闪烁',
      },
      {
        tag: 'perf',
        text: '记住同番最近可用线路，切集或重新进房时优先直连',
      },
      {
        tag: 'fix',
        text: '过滤部分站点异常短片与限流线路，提升自动起播成功率',
      },
    ],
  },
  {
    version: 'v2.5.0',
    date: '2026-12-16',
    title: '最近播放焕新与跨设备同步',
    items: [
      {
        tag: 'feat',
        text: '首页「最近播放」主推卡支持悬停预览本机看过的真实视频关键帧，并可左右滑动切帧',
      },
      {
        tag: 'feat',
        text: '主推卡悬停可直接一键追番（红心）或进入对应集数放映室，点击卡片进入详情页',
      },
      {
        tag: 'feat',
        text: '最近播放记录与秒级观看进度支持云端跨设备同步，多账号自动隔离',
      },
      {
        tag: 'feat',
        text: '顶部新增版本更新公告入口，随时查看历史迭代动态',
      },
      {
        tag: 'perf',
        text: '统一最近播放左右卡片高度对齐，整体排版更紧凑规整',
      },
    ],
  },
  {
    version: 'v2.4.0',
    date: '2026-12-13',
    title: '播源能力全面升级与体验精简',
    items: [
      {
        tag: 'feat',
        text: '重构流媒体播源解析，兼容更多动漫站点与播放协议，大幅提升搜源成功率',
      },
      {
        tag: 'perf',
        text: '自动识别并降权失效播源，优先推荐更稳定流畅的线路',
      },
      {
        tag: 'perf',
        text: '精简全站冗余提示文案，优化 1080p 桌面一屏播放布局',
      },
      {
        tag: 'fix',
        text: '修复权限刷新同步、部分抽屉遮挡以及 Windows 点击焦点框异常',
      },
    ],
  },
  {
    version: 'v2.3.0',
    date: '2026-12-12',
    title: '聊天室互动升级与 AI 找番优化',
    items: [
      {
        tag: 'feat',
        text: '聊天室支持右键回复消息、展示引用卡片并点击定位高亮原消息',
      },
      {
        tag: 'feat',
        text: '支持发送 GIF 动图、拖拽发图，并可将图片一键收藏为常用表情包',
      },
      {
        tag: 'feat',
        text: '房主与管理员支持右键头像进行禁言、踢出及转让房主',
      },
      {
        tag: 'perf',
        text: '优化 AI 助手模糊找番排查准确度与对话风格，修复图片预览按钮样式',
      },
    ],
  },
  {
    version: 'v2.2.0',
    date: '2026-12-06',
    title: '播放流畅度与房间权限加固',
    items: [
      {
        tag: 'perf',
        text: '磁力资源下载完成后统一走原画直出播放，减少起播等待与卡顿',
      },
      {
        tag: 'fix',
        text: '收紧观众端播控与转码权限，去重优化重复弹窗提示',
      },
    ],
  },
  {
    version: 'v2.0.0',
    date: '2026-12-02',
    title: '2.0 正式版发布',
    items: [
      {
        tag: 'feat',
        text: '支持原画直出与四档清晰度（原画直出 / 原画转码 / 720p / 480p）自由切换并保留进度',
      },
      {
        tag: 'feat',
        text: '免注册即用，首次进站自动分配游客账号，可随时设置密码绑定跨设备登录',
      },
      {
        tag: 'feat',
        text: '个人中心焕新为暮夜全景展厅，聚合上次续播、追番展厅与数据源管理',
      },
      {
        tag: 'perf',
        text: '观众端升级倍速平滑同步，首页热门、每日放送与最近播放全面改版',
      },
    ],
  },
]

export const LATEST_CHANGELOG_VERSION = CHANGELOG_LIST[0]?.version ?? ''
