import { ElNotification } from 'element-plus'
import type { NotificationHandle, NotificationOptions, NotificationType } from 'element-plus'
import 'element-plus/es/components/notification/style/css'
import '@/assets/css/notify.less'

/**
 * 通用去重通知封装（Element Plus 2.8 的 ElNotification 原生不支持 grouping，
 * 与 ElMessage 不同；这里统一封装一层，重复提示合并到同一卡片并在右上角递增角标）。
 */
export type AppNotifyOptions = Partial<NotificationOptions> & {
  /** 是否合并当前屏幕上完全相同的活动通知，默认 true */
  dedupe?: boolean
  /** 自定义去重键；不传时按 position + type + title + message(string) 组合 */
  dedupeKey?: string
}

export type AppNotifyParams = AppNotifyOptions | string

interface ActiveEntry {
  key: string
  count: number
  duration: number
  type: NotificationType
  handle: NotificationHandle
  el: HTMLElement | null
  badgeEl: HTMLSpanElement | null
  timer: number | null
  cleanupHover: (() => void) | null
}

const DEFAULT_DURATION = 4500
const activeMap = new Map<string, ActiveEntry>()
let seq = 0

function normalizeOptions(params: AppNotifyParams): AppNotifyOptions {
  if (typeof params === 'string') {
    return { message: params }
  }
  return { ...params }
}

function buildDedupeKey(opts: AppNotifyOptions): string | null {
  if (opts.dedupe === false) return null
  if (opts.dedupeKey) return opts.dedupeKey
  if (opts.message != null && typeof opts.message !== 'string') return null
  const position = opts.position || 'top-right'
  const type = opts.type || ''
  const title = opts.title || ''
  const message = typeof opts.message === 'string' ? opts.message : ''
  return `${position}|${type}|${title}|${message}`
}

function clearTimer(entry: ActiveEntry) {
  if (entry.timer != null) {
    window.clearTimeout(entry.timer)
    entry.timer = null
  }
}

function scheduleClose(entry: ActiveEntry) {
  clearTimer(entry)
  if (entry.duration <= 0) return
  entry.timer = window.setTimeout(() => {
    entry.timer = null
    entry.handle.close()
  }, entry.duration)
}

function renderBadge(entry: ActiveEntry) {
  if (!entry.el || entry.count <= 1) return
  if (!entry.badgeEl) {
    const span = document.createElement('span')
    const variant = entry.type || 'info'
    span.className = `app-notify__badge app-notify__badge--${variant}`
    span.setAttribute('aria-label', '重复提示次数')
    entry.el.appendChild(span)
    entry.badgeEl = span
  }
  entry.badgeEl.textContent = entry.count > 99 ? '99+' : String(entry.count)
  entry.badgeEl.classList.remove('app-notify__badge--bump')
  // 触发一次回流以重播微缩放动效
  void entry.badgeEl.offsetWidth
  entry.badgeEl.classList.add('app-notify__badge--bump')
}

function openNotify(params: AppNotifyParams): NotificationHandle {
  const opts = normalizeOptions(params)
  const key = buildDedupeKey(opts)

  if (!key) {
    const { dedupe: _d, dedupeKey: _k, ...nativeOpts } = opts
    return ElNotification(nativeOpts)
  }

  const existing = activeMap.get(key)
  if (existing) {
    existing.count += 1
    renderBadge(existing)
    scheduleClose(existing)
    return existing.handle
  }

  const markerClass = `app-notify-id-${++seq}`
  const customClass = ['app-notify--grouped', markerClass, opts.customClass]
    .filter(Boolean)
    .join(' ')
  const duration = opts.duration ?? DEFAULT_DURATION
  const userOnClose = opts.onClose
  const { dedupe: _d, dedupeKey: _k, duration: _dur, onClose: _oc, ...rest } = opts

  const entry: ActiveEntry = {
    key,
    count: 1,
    duration,
    type: opts.type || '',
    handle: { close: () => undefined },
    el: null,
    badgeEl: null,
    timer: null,
    cleanupHover: null,
  }

  const handle = ElNotification({
    ...rest,
    customClass,
    // 统一由封装层托管定时关闭，便于重复命中时顺延倒计时并在 hover 时暂停
    duration: 0,
    onClose(vm) {
      clearTimer(entry)
      entry.cleanupHover?.()
      entry.cleanupHover = null
      if (activeMap.get(key) === entry) {
        activeMap.delete(key)
      }
      userOnClose?.(vm)
    },
  })

  entry.handle = handle
  entry.el = document.querySelector<HTMLElement>(`.${markerClass}`)

  if (entry.el && duration > 0) {
    const onEnter = () => clearTimer(entry)
    const onLeave = () => scheduleClose(entry)
    entry.el.addEventListener('mouseenter', onEnter)
    entry.el.addEventListener('mouseleave', onLeave)
    entry.cleanupHover = () => {
      entry.el?.removeEventListener('mouseenter', onEnter)
      entry.el?.removeEventListener('mouseleave', onLeave)
    }
  }

  activeMap.set(key, entry)
  scheduleClose(entry)
  return handle
}

type NotifyTypedFn = (params: AppNotifyParams) => NotificationHandle

interface AppNotify extends NotifyTypedFn {
  success: NotifyTypedFn
  warning: NotifyTypedFn
  info: NotifyTypedFn
  error: NotifyTypedFn
  closeAll: () => void
}

function withType(type: NotificationType): NotifyTypedFn {
  return (params: AppNotifyParams) => {
    const opts = normalizeOptions(params)
    return openNotify({ ...opts, type })
  }
}

export const notify: AppNotify = Object.assign(openNotify, {
  success: withType('success'),
  warning: withType('warning'),
  info: withType('info'),
  error: withType('error'),
  closeAll() {
    for (const entry of activeMap.values()) {
      clearTimer(entry)
      entry.cleanupHover?.()
    }
    activeMap.clear()
    ElNotification.closeAll()
  },
})

export default notify
