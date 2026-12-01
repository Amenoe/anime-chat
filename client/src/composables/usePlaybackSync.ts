import type { Ref } from 'vue'
import type Artplayer from 'artplayer'
import type { PlaybackState } from '@/stores/modules/room'

export interface SyncablePlayer {
  seekTo: (time: number) => void
  setPaused: (paused: boolean) => void
  setPlaybackRate: (rate: number) => void
  getPlaybackRate: () => number
  getPlayer: () => Artplayer | null
}

/**
 * 观众端平滑进度同步（放映室 & 点播室共用）。
 *
 * 解决多人一起看时的两个典型卡顿诱因：
 * 1. **时钟偏差误拉回**：以前直接用 `Date.now() - ps.server_time` 算经过时间，
 *    只要观众电脑本地时间与服务器差 2 秒，每 8 秒心跳都会触发一次硬 seek 清空 HLS 缓冲；
 *    改为记录客户端收到 `playbackState` 的本地时刻 `receivedAt`，只按本地单调差值推算经过时间。
 * 2. **小偏差频繁硬 seek**：以前超过 1.5s 就直接 `currentTime = target`，会冲掉已解码帧并引发重缓冲；
 *    现在 `1.0s ~ 3.5s` 偏差改用微调倍速（`1.08x` / `0.92x`）无感追平，落回 `0.4s` 内恢复 `1.0x`，
 *    仅在暂停对齐或偏差超过 `3.5s` 时执行硬 seek。
 */
export function usePlaybackSync(options: {
  isHost: Ref<boolean>
  playbackState: Ref<PlaybackState | null>
  playerRef: Ref<SyncablePlayer | null>
}) {
  const HARD_SEEK_THRESHOLD = 3.5
  const SOFT_ADJUST_THRESHOLD = 1.0
  const SOFT_RESET_THRESHOLD = 0.4
  const CATCHUP_FAST_RATE = 1.08
  const CATCHUP_SLOW_RATE = 0.92

  /** 最近一次收到 playbackState 的客户端本地时间戳 */
  let stateReceivedAt = 0

  function computeTarget(ps: PlaybackState): number {
    if (ps.paused || !stateReceivedAt) return ps.position
    const elapsedSec = Math.max(0, (Date.now() - stateReceivedAt) / 1000)
    // 兜底上限 30s，避免后台休眠页恢复时跳飞
    return ps.position + Math.min(elapsedSec, 30)
  }

  function applyPlaybackState() {
    const ps = options.playbackState.value
    const p = options.playerRef.value
    if (!ps || !p || options.isHost.value) return
    const art = p.getPlayer()
    if (!art) return

    const target = computeTarget(ps)
    const drift = target - art.currentTime
    const absDrift = Math.abs(drift)

    if (ps.paused) {
      p.setPlaybackRate(1)
      if (absDrift > 1.5) p.seekTo(target)
      p.setPaused(true)
      return
    }

    if (absDrift > HARD_SEEK_THRESHOLD) {
      p.setPlaybackRate(1)
      p.seekTo(target)
    } else if (absDrift > SOFT_ADJUST_THRESHOLD) {
      p.setPlaybackRate(drift > 0 ? CATCHUP_FAST_RATE : CATCHUP_SLOW_RATE)
    } else if (absDrift <= SOFT_RESET_THRESHOLD) {
      p.setPlaybackRate(1)
    }

    p.setPaused(false)
  }

  /** 播放中定期检查微调倍速是否已追平，及时恢复 1.0x（不必等下次 8s 心跳） */
  function checkRateReset(currentTime: number) {
    if (options.isHost.value) return
    const p = options.playerRef.value
    const ps = options.playbackState.value
    if (!p || !ps || ps.paused) return
    if (Math.abs(p.getPlaybackRate() - 1) <= 0.005) return
    const target = computeTarget(ps)
    if (Math.abs(target - currentTime) <= SOFT_RESET_THRESHOLD) {
      p.setPlaybackRate(1)
    }
  }

  watch(
    options.playbackState,
    (ps) => {
      stateReceivedAt = ps ? Date.now() : 0
      if (options.isHost.value) return
      applyPlaybackState()
    },
    { immediate: true },
  )

  return {
    applyPlaybackState,
    checkRateReset,
  }
}
