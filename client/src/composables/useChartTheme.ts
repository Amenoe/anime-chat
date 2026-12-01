import { computed, ref } from 'vue'

/**
 * 图表配色：运行时从 CSS 变量读取（ECharts Canvas 无法直接消费 CSS 变量）。
 * 监听 `<html data-theme>` 属性变化递增 `themeVersion`，确保任意路径切主题都能触发重绘。
 */
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function currentTheme(): 'dark' | 'light' {
  if (typeof document === 'undefined') return 'dark'
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
}

const themeVersion = ref(0)
if (typeof window !== 'undefined') {
  new MutationObserver(() => {
    themeVersion.value += 1
  }).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
}

/** 图表用的一套语义色 */
export interface IChartColors {
  primary: string
  warn: string
  danger: string
  /** 第三个系列色。没有对应令牌，只能按主题给两档 */
  accent: string
  font: string
  fontDim: string
  split: string
  /** 面板底色，用于 tooltip 背景 */
  surface: string
}

export function useChartTheme() {
  // 读 themeVersion 建立响应式依赖；真实取值仍以 DOM 属性为准
  const isLight = computed(() => {
    void themeVersion.value
    return currentTheme() === 'light'
  })

  const colors = computed<IChartColors>(() => {
    // 显式建立对 themeVersion 的依赖：否则主题切换后读到的还是旧变量值
    void themeVersion.value
    return {
      primary: cssVar('--primary-color', '#68c6bd'),
      warn: cssVar('--warning-color', 'rgba(240, 173, 78, 1)'),
      danger: cssVar('--el-color-danger', 'rgba(245, 108, 108, 1)'),
      // 第三系列色无 CSS 令牌，亮色底用深紫保证对比度
      accent: isLight.value ? '#6b4fc7' : 'rgba(150, 130, 230, 1)',
      font: cssVar('--font-color', '#ffffff'),
      fontDim: cssVar('--font-unactive-color', 'rgba(255, 255, 255, 0.6)'),
      split: cssVar('--surface-strong', 'rgba(255, 255, 255, 0.08)'),
      surface: cssVar('--aside-bg-color', '#2f3042'),
    }
  })

  /** 折线与柱状通用的坐标轴样式 */
  const axisBase = computed(() => {
    const c = colors.value
    return {
      axisLine: { lineStyle: { color: c.split } },
      axisLabel: { color: c.fontDim, fontSize: 11 },
      splitLine: { lineStyle: { color: c.split } },
    }
  })

  /** 图例文字样式（两种主题都要显式给，默认色是给浅色底设计的） */
  const legendTextStyle = computed(() => ({
    color: colors.value.fontDim,
    fontSize: 11,
  }))

  /** tooltip 样式：默认是白底黑字，暗色主题下非常刺眼 */
  const tooltipStyle = computed(() => {
    const c = colors.value
    return {
      backgroundColor: c.surface,
      borderColor: c.split,
      borderWidth: 1,
      textStyle: { color: c.font, fontSize: 12 },
    }
  })

  return { isLight, colors, axisBase, legendTextStyle, tooltipStyle }
}
