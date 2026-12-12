const KEYBOARD_NAV_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

let initialized = false

/**
 * 区分键盘导航与鼠标/触屏点击焦点（跨 Windows / macOS 兼容）。
 *
 * Windows Chrome / Edge 在弹窗回焦、异步 preventDefault 或 Element Plus 触发器上，
 * 鼠标点击容易误触发 `:focus-visible` 导致元素外圈残留突兀边框。
 * 仅在真实按下键盘导航键时打上 `data-focus-mode="keyboard"`，指针交互立即清除。
 */
export function initFocusModality() {
  if (initialized || typeof window === 'undefined' || typeof document === 'undefined') return
  initialized = true

  const root = document.documentElement

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (KEYBOARD_NAV_KEYS.has(e.key)) {
      root.setAttribute('data-focus-mode', 'keyboard')
    }
  }

  const onPointer = () => {
    if (root.hasAttribute('data-focus-mode')) {
      root.removeAttribute('data-focus-mode')
    }
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('pointerdown', onPointer, true)
  window.addEventListener('mousedown', onPointer, true)
  window.addEventListener('touchstart', onPointer, { capture: true, passive: true })
}
