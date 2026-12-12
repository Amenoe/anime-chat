<template>
  <div
    class="anime-player"
    :class="{ 'anime-player--controlled': controlled, 'anime-player--fit': fitContainer }"
  >
    <div class="anime-player__stage">
      <div ref="elRef" class="anime-player__el" />
      <button
        v-if="controlled && autoplayBlocked && !paused"
        type="button"
        class="anime-player__sync-overlay"
        @click="resumeFromAutoplayBlock"
      >
        点击同步房主播放
      </button>
    </div>
    <p v-if="hint" class="anime-player__hint">{{ hint }}</p>
    <div v-if="subtitles?.length || (qualities?.length ?? 0) > 1" class="anime-player__subs">
      <template v-if="(qualities?.length ?? 0) > 1">
        <span class="anime-player__subs-label">清晰度</span>
        <el-select
          :model-value="quality"
          size="small"
          class="anime-player__subs-quality"
          @update:model-value="onSelectQuality"
        >
          <el-option
            v-for="q in qualities"
            :key="q.key"
            :value="q.key"
            :label="q.key === defaultQuality ? `${q.label}（推荐）` : q.label"
          />
        </el-select>
      </template>
      <template v-if="subtitles?.length">
        <span class="anime-player__subs-label">字幕</span>
        <el-select v-model="activeSub" size="small" class="anime-player__subs-select">
          <el-option :value="-1" label="关闭" />
          <el-option v-for="s in subtitles" :key="s.index" :value="s.index" :label="s.label" />
        </el-select>
        <span class="anime-player__subs-label">字号</span>
        <el-select v-model="subScale" size="small" class="anime-player__subs-size">
          <el-option v-for="o in subSizeOptions" :key="o.value" :value="o.value" :label="o.label" />
        </el-select>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import Artplayer from 'artplayer'
import Hls from 'hls.js'
import artplayerPluginDanmuku from 'artplayer-plugin-danmuku'
import type { Danmu } from 'artplayer-plugin-danmuku'
import { useDanmakuSettings } from '@/composables/useDanmakuSettings'

const props = defineProps<{
  /** 可播放 URL（已含 token 的 stream 或 m3u8） */
  url?: string | null
  /** 标题展示 */
  title?: string
  /** 观众模式：跟随房主，禁用播放/暂停、进度条拖动、快进快退与右键菜单（全屏/音量仍可用） */
  controlled?: boolean
  /** 当前房间同步的播放状态，用于播放器首次就绪时决定是否播放 */
  paused?: boolean
  /** 弹幕列表；为空则不显示弹幕 */
  danmaku?: Danmu[]
  /** 内嵌字幕轨（后端把 ASS/SRT 转成 VTT；`-1` 表示关闭） */
  subtitles?: Array<{ index: number; label: string; url: string }>
  /** 转码 HLS 可选清晰度列表（长度 > 1 时显示清晰度切换下拉） */
  qualities?: Array<{ key: string; label: string; height?: number }>
  /** 当前选中的清晰度 key */
  quality?: string
  /** 服务端推荐的默认清晰度 key（用于标注「推荐」） */
  defaultQuality?: string
  /**
   * 缓冲不足时自动重试（点播室用）。
   *
   * 边下边播时服务端在文件还没下到该区间会返回 503，`<video>` 只会触发一次 error，
   * 不会自己重试；这里隔 2s 用带 cache-bust 的同一地址重建播放器并 seek 回原进度，
   * 直到数据够用或超过次数上限。
   */
  autoRetry?: boolean
  /** 桌面端由父级 flex 容器分配剩余高度，避免 1080p 等常见视口下底部控制栏溢出需要滚动 */
  fitContainer?: boolean
}>()

const emit = defineEmits<{
  timeupdate: [currentTime: number]
  play: [currentTime: number]
  pause: [currentTime: number]
  seek: [currentTime: number]
  error: []
  'quality-change': [quality: string]
  'remux-failed': []
}>()

function onSelectQuality(val: string) {
  if (val && val !== props.quality) emit('quality-change', val)
}

const elRef = ref<HTMLDivElement | null>(null)
const hint = ref('')
let player: Artplayer | null = null
/** 当前显示的字幕轨（-1 = 关闭） */
const activeSub = ref<number>(-1)

/**
 * 字幕字号（百分比，相对浏览器默认 cue 字号）。
 *
 * 原生 <track> 的样式只能用 `video::cue` 控制，而 ::cue 读不到 CSS 变量，
 * 所以这里动态维护一条样式规则；偏好存 localStorage，点播室/放映室共用。
 */
const SUB_SIZE_KEY = 'player-subtitle-size'
const subSizeOptions = [
  { label: '小', value: 60 },
  { label: '较小', value: 80 },
  { label: '标准', value: 100 },
  { label: '大', value: 120 },
]
const savedScale = Number(localStorage.getItem(SUB_SIZE_KEY))
const subScale = ref<number>(subSizeOptions.some((o) => o.value === savedScale) ? savedScale : 100)
let cueStyleEl: HTMLStyleElement | null = null

function applyCueStyle() {
  if (!cueStyleEl) {
    cueStyleEl = document.createElement('style')
    document.head.appendChild(cueStyleEl)
  }
  cueStyleEl.textContent = `.anime-player__video::cue { font-size: ${subScale.value}%; }`
}

watch(subScale, (v) => {
  localStorage.setItem(SUB_SIZE_KEY, String(v))
  applyCueStyle()
})
/** 自动重试：第几次、重试后要回跳到的进度、定时器（指数退避，避免重试风暴） */
let retryCount = 0
let pendingSeek = 0
let retryTimer: ReturnType<typeof setTimeout> | null = null
const MAX_RETRY = 12
// 禁用 Artplayer 内部连续 5 次 1s 无退避重连，统一由下方 video:error 做指数退避重试
Artplayer.RECONNECT_TIME_MAX = 0
/** 同会话清晰度无缝切换：记住切前播放态，并短暂抑制内部 seek/pause 广播给房间成员 */
let resumePlayAfterSwitch = false
let suppressSyncEmit = false
/** 插件实例（art.plugins.artplayerPluginDanmuku），用于换集热更新弹幕 */
interface DanmakuHandle {
  load: (items: Danmu[]) => void
  show: () => void
  hide: () => void
  config: (option: Record<string, unknown>) => void
}
let danmakuPlugin: DanmakuHandle | null = null

const danmakuSettings = useDanmakuSettings()

/** 正在把「服务端读回的偏好」应用给插件；期间不要回写，避免无谓请求 */
let applyingRemote = false
/** 用户手动暂停标记：暂停后缓冲触发的 play 事件应忽略 */
let userPaused = false
/** 观众模式：正在同步房主播放/暂停状态（避免被观众本地播控拦截误反弹） */
let applyingHostPause = false
/** 观众模式：浏览器自动播放策略拦住了 play()，展示一次性「点击同步房主播放」浮层 */
const autoplayBlocked = ref(false)
/** 观众模式绑定在 Artplayer 内部节点上的拦截清理器 */
let cleanupViewerLock: (() => void) | null = null

/**
 * 用户任何一次按下（点播放按钮、点画面、拖进度条）都视为「他想让播放器动起来」，
 * 于是解除 userPaused。
 *
 * 用捕获阶段：pointerdown 必然早于 Artplayer 内部触发的 play，
 * 所以 play 事件到达时标记已是 false，不会被误拦。
 * 缓冲导致的自动 play 没有 pointerdown，标记保持 true，仍会被拦下 —— 正是想要的行为。
 *
 * 这个函数是修「暂停后无法继续播放」的关键：原来标记只由 setPaused() 解除，
 * 而详情页不走放映室同步，于是一次暂停后 play 永远被拦，播放器彻底卡死。
 */
function clearUserPaused() {
  userPaused = false
}

/**
 * 只挂**当前选中**的那一条字幕。
 *
 * 一开始是每条都挂 <track> 再切 mode，但浏览器把多条 subtitle 轨道都置成
 * `showing`（双语字幕会整屏叠字）；改成「同一时刻只存在一个 track 元素」，
 * 行为确定得多。
 */
function mountSubtitle() {
  const video = player?.video
  if (!video) return
  video.querySelectorAll('track').forEach((el) => el.remove())
  const list = props.subtitles || []
  const chosen = list.find((s) => s.index === activeSub.value)
  if (!chosen) return
  const el = document.createElement('track')
  el.kind = 'subtitles'
  el.label = chosen.label
  el.srclang = 'zh'
  el.src = chosen.url
  el.default = true
  video.appendChild(el)
}

/** 字幕轨变化（换源/换会话/拉到新轨）时校正选择 */
function attachSubtitles() {
  const list = props.subtitles || []
  if (!list.length) {
    activeSub.value = -1
    mountSubtitle()
    return
  }
  if (!list.some((s) => s.index === activeSub.value)) activeSub.value = list[0].index
  mountSubtitle()
}

/** 兜底：seek / 重建播放器后浏览器可能把 track 的 mode 重置掉，播放中保持它可见 */
function ensureSubtitleMode() {
  const video = player?.video
  if (!video || activeSub.value === -1) return
  const track = video.textTracks[0]
  if (track && track.mode !== 'showing') track.mode = 'showing'
}

watch(activeSub, () => mountSubtitle())
watch(
  () => props.subtitles,
  () => {
    if (player) attachSubtitles()
  },
  { deep: true },
)

function destroy() {
  if (retryTimer) {
    clearTimeout(retryTimer)
    retryTimer = null
  }
  danmakuPlugin = null
  autoplayBlocked.value = false
  cleanupViewerLock?.()
  cleanupViewerLock = null
  elRef.value?.removeEventListener('pointerdown', clearUserPaused, true)
  if (player) {
    try {
      player.destroy(false)
    } catch {
      /* ignore */
    }
    player = null
  }
}

/**
 * 观众模式：锁死播放/暂停、进度条、右键菜单与键盘播控（全屏/音量/弹幕仍可用）。
 *
 * ⚠️ 不要用「给外层容器设 `pointer-events: none`」来实现这件事（旧实现就是）：
 * 1. 那会连全屏、音量按钮一起点不动，手机上连横屏全屏都进不去；
 * 2. 点了全屏之后 Artplayer 会把播放器节点搬到 `document.body`（`FULLSCREEN_WEB_IN_BODY`），
 *    挂在祖先上的规则随之失效 —— 观众反而能在全屏里拖动进度条或点暂停。
 *
 * 把禁用样式与事件拦截直接挂在 Artplayer 内部节点上：节点被搬走也依然生效，
 * 且点击视频区不会触发 play/pause 切换（保留双击全屏）。
 */
function lockViewerControls(art: Artplayer) {
  const { $progress, $state, $contextmenu, $controlsLeft, $video, $player } = art.template
  if ($progress) {
    $progress.style.pointerEvents = 'none'
    $progress.style.cursor = 'default'
  }
  if ($state) {
    $state.style.display = 'none'
    $state.style.pointerEvents = 'none'
  }
  if ($contextmenu) {
    $contextmenu.style.display = 'none'
  }
  const playBtn = $controlsLeft?.querySelector<HTMLElement>('.art-control-playAndPause')
  if (playBtn) {
    playBtn.style.display = 'none'
  }

  const blockVideoClick = (e: Event) => {
    e.stopPropagation()
    e.preventDefault()
  }
  const blockPlayKeys = (e: KeyboardEvent) => {
    if (
      e.code === 'Space' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'KeyK' ||
      e.code === 'KeyJ' ||
      e.code === 'KeyL'
    ) {
      e.stopPropagation()
      e.preventDefault()
    }
  }

  $video?.addEventListener('click', blockVideoClick, true)
  $player?.addEventListener('keydown', blockPlayKeys, true)
  cleanupViewerLock = () => {
    $video?.removeEventListener('click', blockVideoClick, true)
    $player?.removeEventListener('keydown', blockPlayKeys, true)
  }
}

function resumeFromAutoplayBlock() {
  if (!player || props.paused) {
    autoplayBlocked.value = false
    return
  }
  setPaused(false)
}

/**
 * 移动端「全屏后没横过来」的兜底。
 *
 * Artplayer 的 `autoOrientation` 只在进入网页全屏 200ms 后判断一次「视频是横的、屏幕是竖的」。
 * 观众进房时如果房主正暂停在 0:00，分片还没加载、`videoWidth` 是 0，这次判断就会落空，
 * 而且插件不会再试 —— 于是全屏后一直竖屏（线上实测踩到）。
 *
 * 这里等 `loadedmetadata` 后重新发一次 `fullscreenWeb` 事件：插件自己的处理器会再判断一次，
 * 旋转、`isRotate`、退出全屏时的清理都还走它那一套，不用另写一份 CSS。
 */
function retryAutoOrientation() {
  const art = player
  if (!art || !art.fullscreenWeb) return
  // 只在移动端补：Artplayer 给移动端播放器加了 art-mobile，桌面端不该被转
  const el = art.template?.$player
  if (!el || !el.classList.contains('art-mobile')) return
  if (el.classList.contains('art-auto-orientation')) return
  if (!art.video.videoWidth) return
  art.emit('fullscreenWeb', true)
}

function createPlayer(url: string) {
  if (!elRef.value) return
  destroy()
  hint.value = ''
  userPaused = false

  // 代理 stream 路径无 .m3u8：必须靠 type=m3u8 query（BT progressive 不带此参数）
  const isHls = /\.m3u8(\?|$)/i.test(url) || /[?&]type=m3u8\b/i.test(url)
  const readonly = !!props.controlled

  const options: ConstructorParameters<typeof Artplayer>[0] = {
    container: elRef.value,
    url,
    volume: 0.7,
    autoplay: false,
    pip: !readonly,
    fullscreen: true,
    fullscreenWeb: true,
    setting: !readonly,
    playbackRate: !readonly,
    aspectRatio: !readonly,
    /*
     * 观众模式禁用键盘快进/快退（hotkey）、视频区左右滑动 seek（gesture）与长按倍速（fastForward）：
     * 进度与播放态完全以房主为准；进度条/播控按钮/点击切换另用 lockViewerControls() 锁死。
     */
    hotkey: !readonly,
    gesture: !readonly,
    fastForward: !readonly,
    /*
     * 移动端全屏自动横屏（Artplayer 内置插件，桌面端会自动跳过）：
     * - 原生全屏（Android Chrome）→ screen.orientation.lock('landscape')
     * - Web 全屏（iOS 等不支持方向锁的浏览器）→ 退化成 CSS 旋转 90° 铺满
     */
    autoOrientation: true,
    // Artplayer 内部把 theme 写进元素行内样式变量 --art-theme（setProperty），
    // 因此这里传 var() 可由浏览器解析并跟随主题切换，避免写死主题色。
    theme: 'var(--primary-color)',
    lang: 'zh-cn',
    moreVideoAttr: {
      crossOrigin: 'anonymous',
    },
  }

  if (isHls) {
    options.type = 'm3u8'
    options.customType = {
      m3u8(video: HTMLVideoElement, u: string, art: Artplayer) {
        const isRemuxStream = /[?&]quality=remux\b/i.test(u)
        let remuxFallbackTriggered = false
        const triggerRemuxFallback = () => {
          if (!isRemuxStream || remuxFallbackTriggered) return
          remuxFallbackTriggered = true
          hint.value = '当前浏览器不支持原画直出解码，已自动切换为兼容转码档位'
          emit('remux-failed')
        }

        if (Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            // 服务端已改为连续单进程整集落盘缓存：前端保持轻量 36s（约 6 片）前向缓冲即可，
            // 避免切点/拖动产生多余请求，已播超过 30s 的旧缓冲自动回收
            maxBufferLength: 36,
            maxMaxBufferLength: 60,
            backBufferLength: 30,
            startFragPrefetch: true,
            maxBufferHole: 0.5,
            manifestLoadPolicy: {
              default: {
                maxTimeToFirstByteMs: 20000,
                maxLoadTimeMs: 30000,
                timeoutRetry: {
                  maxNumRetry: 6,
                  retryDelayMs: 1500,
                  maxRetryDelayMs: 3000,
                },
                errorRetry: {
                  maxNumRetry: 6,
                  retryDelayMs: 1500,
                  maxRetryDelayMs: 3000,
                },
              },
            },
            fragLoadPolicy: {
              default: {
                // 配合后端 12s 有界等待 + 503 Retry-After 退避：不干等 30s 超时，1.5s 后快速重试命中
                maxTimeToFirstByteMs: 20000,
                maxLoadTimeMs: 60000,
                timeoutRetry: {
                  maxNumRetry: 15,
                  retryDelayMs: 1500,
                  maxRetryDelayMs: 3000,
                },
                errorRetry: {
                  maxNumRetry: 15,
                  retryDelayMs: 1500,
                  maxRetryDelayMs: 3000,
                },
              },
            },
            xhrSetup(xhr) {
              xhr.withCredentials = false
            },
          })
          // 致命媒体/网络错误优先就地恢复；原画直出若浏览器实际解码失败则自动无感降级到 H.264 720p
          let mediaRecoverCount = 0
          let networkRecoverCount = 0
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (
              isRemuxStream &&
              data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR
            ) {
              triggerRemuxFallback()
              return
            }
            if (!data.fatal) return
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (isRemuxStream && mediaRecoverCount >= 1) {
                triggerRemuxFallback()
                return
              }
              if (mediaRecoverCount < 3) {
                mediaRecoverCount += 1
                hls.recoverMediaError()
                return
              }
            }
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoverCount < 3) {
              networkRecoverCount += 1
              hls.startLoad()
            }
          })
          hls.loadSource(u)
          hls.attachMedia(video)
          art.on('destroy', () => {
            try {
              hls.destroy()
            } catch {
              /* ignore */
            }
          })
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          if (isRemuxStream) {
            video.addEventListener('error', triggerRemuxFallback, { once: true })
          }
          video.src = u
        } else {
          art.notice.show = '当前浏览器不支持 HLS'
        }
      },
    }
  }

  /*
   * 弹幕用 artplayer-plugin-danmuku。
   *
   * `mount` 不传 = 默认挂在**播放器控制栏中部**，开关也在控制栏上（要求如此）。
   * `emitter: false`：本站没有弹幕发送接口，摆一个发不出去的输入框只会误导人。
   */
  options.plugins = [
    artplayerPluginDanmuku({
      danmuku: props.danmaku ?? [],
      // 默认值；用户保存过的偏好覆盖它们（见下面的 config 应用）
      speed: 8,
      opacity: 1,
      fontSize: 25,
      antiOverlap: true,
      synchronousPlayback: true,
      emitter: false,
      visible: true,
      margin: [10, '25%'],
      ...danmakuSettings.settings.value,
    }),
  ]

  player = new Artplayer(options)
  // ::cue 只能作用在 video 元素上，加个 class 让字号规则精确命中
  player.video.classList.add('anime-player__video')
  if (readonly) lockViewerControls(player)

  // 进全屏时视频还没有尺寸（房主暂停在 0:00）→ 等 metadata 到了再让插件判断一次
  player.on('fullscreenWeb', (on: boolean) => {
    if (!on || !player) return
    if (player.video.videoWidth > 0) return
    player.once('video:loadedmetadata', () => {
      setTimeout(retryAutoOrientation, 350)
    })
  })
  danmakuPlugin =
    (player.plugins as Record<string, DanmakuHandle> | undefined)?.artplayerPluginDanmuku ?? null

  /*
   * 应用用户已保存的弹幕偏好。
   *
   * 必须显式 load()：`settings` 是模块级单例，只有 load 过才有值；
   * 上面 `...danmakuSettings.settings.value` 展开的是**上一次 load 的结果**，
   * 首次进站时它是空的 —— 这也是「换了部番设置就重置」的根因：
   * 换番会重建播放器，若从未 load 过就永远拿默认值。
   */
  void danmakuSettings.load().then(() => {
    const saved = danmakuSettings.settings.value
    if (!danmakuPlugin || !Object.keys(saved).length) return
    // 应用期间不要回写：插件的 config() 内部会 emit 一次 config，
    // 不挡住的话刚读回来的值又被存一遍，纯属多余请求。
    applyingRemote = true
    try {
      danmakuPlugin.config(saved as Record<string, unknown>)
    } finally {
      applyingRemote = false
    }
  })

  // 用户在控制栏开关 / 设置面板里改动 → 记下来
  // 插件自定义事件不在 Artplayer 的类型声明里，用 any 承接（值仍是插件的完整 option）
  player.on(
    'artplayerPluginDanmuku:config' as never,
    ((option: unknown) => {
      if (applyingRemote) return
      danmakuSettings.save(option as Parameters<typeof danmakuSettings.save>[0])
    }) as never,
  )
  // 开关走的是 hide/show 而不是 config（插件里 visible 由这两个方法维护），单独记
  player.on('artplayerPluginDanmuku:hide', () => {
    if (!applyingRemote) danmakuSettings.save({ visible: false })
  })
  player.on('artplayerPluginDanmuku:show', () => {
    if (!applyingRemote) danmakuSettings.save({ visible: true })
  })

  // 手动触发首次播放（autoplay:false 避免暂停后缓冲自动续播）
  player.on('ready', () => {
    if (!player) return
    const wasSwitching = suppressSyncEmit
    const shouldResume = resumePlayAfterSwitch
    resumePlayAfterSwitch = false
    if (pendingSeek > 0.5) {
      try {
        player.currentTime = pendingSeek
      } catch {
        /* seek 失败就从头播 */
      }
      pendingSeek = 0
    }
    if (wasSwitching) {
      setTimeout(() => {
        suppressSyncEmit = false
      }, 200)
    }
    if ((shouldResume || !props.controlled) && !props.paused) {
      const r = player.play?.()
      if (r && typeof (r as Promise<void>).catch === 'function') {
        ;(r as Promise<void>).catch(() => {})
      }
    }
  })

  player.on('video:playing', () => {
    retryCount = 0
    hint.value = ''
  })

  player.on('video:timeupdate', () => {
    if (!player) return
    ensureSubtitleMode()
    if (player.currentTime > 0.5) pendingSeek = player.currentTime
    emit('timeupdate', player.currentTime)
  })
  player.on('play', () => {
    if (props.controlled) {
      // 观众模式兜底：拦截耳机按键/媒体键/脚本触发的本地起播，强制对齐房主状态
      if (!applyingHostPause && props.paused && player) {
        applyingHostPause = true
        try {
          player.pause()
        } finally {
          applyingHostPause = false
        }
        return
      }
      autoplayBlocked.value = false
      return
    }
    /*
     * 忽略「非用户发起」的自动播放：用户手动暂停后，缓冲就绪时浏览器可能自己 play。
     *
     * ⚠️ `userPaused` 必须能被用户操作解除，否则一次暂停就再也播不了 ——
     * 这里靠下面的 pointerdown 解除（用户点播放按钮时先触发 pointerdown）。
     */
    if (userPaused && player) {
      player.pause()
      return
    }
    if (player && !suppressSyncEmit) emit('play', player.currentTime)
  })

  // 房主/单人模式：用户一按下就解除暂停标记；观众模式不响应本地点击解暂停
  if (!readonly) {
    elRef.value?.addEventListener('pointerdown', clearUserPaused, true)
  }
  player.on('pause', () => {
    if (props.controlled) {
      // 观众模式兜底：房主正在播放时禁止观众通过媒体键/原生控件暂停
      if (!applyingHostPause && !props.paused && player && !player.video.ended) {
        applyingHostPause = true
        try {
          const r = player.play?.()
          if (r && typeof (r as Promise<void>).catch === 'function') {
            ;(r as Promise<void>).catch(() => {
              autoplayBlocked.value = true
            })
          }
        } finally {
          applyingHostPause = false
        }
      }
      return
    }
    userPaused = true
    if (player && !suppressSyncEmit) emit('pause', player.currentTime)
  })
  player.on('seek', () => {
    if (props.controlled) return
    if (player && !suppressSyncEmit) emit('seek', player.currentTime)
  })

  // 字幕：把 <track> 挂到播放器自己的 video 上（换源重建播放器后会再挂一次）
  attachSubtitles()

  // 监听原生 video:error（已关闭 Artplayer 内置 5 连重连），单次错误按指数退避重建，防止重试风暴
  player.on('video:error', () => {
    emit('error')
    if (!props.autoRetry || !props.url) {
      hint.value = '播放失败：请更换数据源重试'
      return
    }
    if (retryTimer) return
    if (retryCount >= MAX_RETRY) {
      hint.value = '长时间缓冲不足，请换源或等下载完成'
      return
    }
    retryCount += 1
    pendingSeek = Math.max(pendingSeek, player?.currentTime || 0)
    const delayMs = Math.min(8000, Math.round(2000 * Math.pow(1.5, retryCount - 1)))
    hint.value = `缓冲中，${(delayMs / 1000).toFixed(0)}s 后重试（${retryCount}/${MAX_RETRY}）…`
    retryTimer = setTimeout(() => {
      retryTimer = null
      const base = props.url
      if (!base) return
      const sep = base.includes('?') ? '&' : '?'
      createPlayer(`${base}${sep}_r=${retryCount}`)
    }, delayMs)
  })
}

/** 换集时热更新弹幕（用插件 load() 而非重建播放器，避免丢进度与重新同步） */
watch(
  () => props.danmaku,
  (items) => {
    // 兜底重新取一次：插件在 `new Artplayer()` 后即可用（实测），
    // 但若将来它在 ready 之后才挂载，这里的重取能避免「换集后弹幕不更新」。
    if (!danmakuPlugin && player) {
      danmakuPlugin =
        (player.plugins as Record<string, DanmakuHandle> | undefined)?.artplayerPluginDanmuku ??
        null
    }
    danmakuPlugin?.load(items ?? [])
  },
)

function seekTo(time: number) {
  if (player) player.currentTime = time
}

function setPaused(paused: boolean) {
  if (!player) return
  applyingHostPause = true
  try {
    if (paused) {
      userPaused = true
      autoplayBlocked.value = false
      if (!player.video.paused) player.pause()
    } else {
      userPaused = false
      // 已在播放时不重复调 play()，避免每 8s 心跳产生无谓调用
      if (!player.video.paused && !player.video.ended) {
        autoplayBlocked.value = false
        return
      }
      // play() 返回 promise，seek 缓冲 / 自动播放策略下可能 reject，需兜住
      const r = player.play?.()
      if (r && typeof (r as Promise<void>).then === 'function') {
        ;(r as Promise<void>)
          .then(() => {
            autoplayBlocked.value = false
          })
          .catch(() => {
            if (props.controlled) autoplayBlocked.value = true
          })
      }
    }
  } finally {
    applyingHostPause = false
  }
}

function setPlaybackRate(rate: number) {
  if (!player?.video) return
  const clamped = Math.min(1.5, Math.max(0.5, rate))
  if (Math.abs(player.video.playbackRate - clamped) > 0.005) {
    player.video.playbackRate = clamped
  }
}

function getPlaybackRate(): number {
  return player?.video?.playbackRate ?? 1
}

function getPlayer(): Artplayer | null {
  return player
}

function clearHint() {
  hint.value = ''
}

function isSameHlsPlaylist(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const pa = a.split('?')[0]
  const pb = b.split('?')[0]
  return pa === pb && /\/hls\.m3u8$/i.test(pa)
}

watch(
  () => props.url,
  (u, prevU) => {
    hint.value = ''
    retryCount = 0
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (u && isSameHlsPlaylist(prevU, u)) {
      // 同会话切换清晰度：保留当前播放进度与播放状态，不向房间误广播 pause/seek
      pendingSeek = Math.max(pendingSeek, player?.currentTime || 0)
      resumePlayAfterSwitch = player ? !player.video.paused : !props.paused
      suppressSyncEmit = true
      createPlayer(u)
      return
    }
    pendingSeek = 0
    resumePlayAfterSwitch = false
    suppressSyncEmit = false
    if (u) createPlayer(u)
    else destroy()
  },
)

// 房主转让（观众 → 房主）时重建播放器并保留当前进度与播放态，立即解锁全部播控
watch(
  () => props.controlled,
  () => {
    if (!props.url || !player) return
    pendingSeek = Math.max(pendingSeek, player.currentTime || 0)
    resumePlayAfterSwitch = !player.video.paused
    suppressSyncEmit = true
    createPlayer(props.url)
  },
)

onMounted(() => {
  applyCueStyle()
  if (props.url) createPlayer(props.url)
})

onBeforeUnmount(() => {
  cueStyleEl?.remove()
  cueStyleEl = null
  destroy()
})

defineExpose({ seekTo, setPaused, setPlaybackRate, getPlaybackRate, getPlayer, clearHint })
</script>

<style scoped lang="less">
.anime-player {
  width: 100%;
  border-radius: 12px;
  overflow: hidden;
  background: #000;
  border: 1px solid rgba(104, 198, 189, 0.15);

  &__stage {
    position: relative;
    width: 100%;
  }

  &__el {
    width: 100%;
    aspect-ratio: 16 / 9;
    max-height: 70vh;
  }

  &--fit {
    flex: 1;
    min-height: 0;
    height: 100%;
    display: flex;
    flex-direction: column;

    .anime-player__stage {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }

    .anime-player__el {
      flex: 1;
      min-height: 0;
      height: 100%;
      aspect-ratio: auto;
      max-height: none;
    }

    .anime-player__hint,
    .anime-player__subs {
      flex-shrink: 0;
    }
  }

  &__sync-overlay {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    z-index: 30;
    padding: 10px 20px;
    border-radius: 999px;
    border: 1px solid var(--primary-color);
    background: rgba(15, 20, 28, 0.82);
    color: var(--primary-color);
    font-size: 14px;
    font-weight: 500;
    cursor: pointer;
    backdrop-filter: blur(8px);
    transition: background-color 0.2s, transform 0.2s;

    &:hover {
      background: rgba(15, 20, 28, 0.94);
      transform: translate(-50%, -50%) scale(1.03);
    }
  }

  &__hint {
    margin: 0;
    padding: 8px 12px;
    font-size: 12px;
    color: var(--font-unactive-color);
    background: var(--aside-bg-color);
  }

  &__subs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    background: var(--aside-bg-color);
    border-top: 1px solid rgba(104, 198, 189, 0.12);

    &-label {
      font-size: 12px;
      color: var(--font-unactive-color);
    }

    &-quality {
      width: 196px;
    }

    &-select {
      width: 160px;
    }

    &-size {
      width: 96px;
    }
  }
}

@media (max-width: 768px) {
  .anime-player {
    border-radius: 0;

    &__el {
      max-height: 50vh;
    }

    &--fit {
      flex: none;
      height: auto;

      .anime-player__stage {
        flex: none;
      }

      .anime-player__el {
        flex: none;
        height: auto;
        aspect-ratio: 16 / 9;
        max-height: 50vh;
      }
    }
  }
}
</style>
