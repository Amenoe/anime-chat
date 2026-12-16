<template>
  <div ref="rootRef" class="recent-play">
    <div class="recent-play__header">
      <div class="recent-play__heading">
        <span class="recent-play__title">最近播放</span>
        <span class="recent-play__tip">近 30 天观看记录</span>
      </div>
      <button v-if="hasMore" type="button" class="recent-play__toggle" @click="showAll = !showAll">
        {{ showAll ? '收起' : `展开全部 (${list.length})` }}
      </button>
    </div>

    <div class="recent-layout" :class="{ 'recent-layout--single': list.length === 1 }">
      <!-- 主推续看卡：方案 B（左贴边羽化海报 + Hover 本地关键帧预览） -->
      <article
        v-if="heroItem"
        class="recent-hero"
        :class="{ 'has-frames': snapshotFrames.length > 0 }"
        @click="goDetail(heroItem.bangumiId)"
        @mouseenter="onHeroEnter"
        @mouseleave="onHeroLeave"
        @mousemove="onHeroMove"
      >
        <div class="recent-hero__base">
          <div class="recent-hero__media">
            <img
              :src="
                failedCovers[heroItem.bangumiId]
                  ? defaultCover
                  : bangumiImage(heroItem.cover) || defaultCover
              "
              :alt="heroItem.title"
              loading="lazy"
              @error="failedCovers[heroItem.bangumiId] = true"
            />
            <div class="recent-hero__media-fade" aria-hidden="true" />
            <button
              type="button"
              class="recent-hero__play-orb"
              :disabled="watchRoomLoading"
              title="继续观看"
              aria-label="继续观看"
              @click.stop="onDirectPlay(heroItem)"
            >
              <svg
                viewBox="0 0 24 24"
                width="15"
                height="15"
                fill="currentColor"
                aria-hidden="true"
              >
                <polygon points="7 4 20 12 7 20 7 4" />
              </svg>
            </button>
          </div>

          <div class="recent-hero__body">
            <div class="recent-hero__top">
              <span class="recent-hero__badge">上次观看</span>
              <span class="recent-hero__time">{{ relativeTime(heroItem.time) }}</span>
            </div>

            <div class="recent-hero__headline">
              <h3 class="recent-hero__title" :title="heroItem.title">{{ heroItem.title }}</h3>
              <p v-if="heroSubTitle" class="recent-hero__sub" :title="heroSubTitle">
                {{ heroSubTitle }}
              </p>
            </div>

            <div v-if="heroProgress" class="recent-hero__progress">
              <div class="recent-hero__progress-row">
                <span class="recent-hero__progress-left">{{ heroProgress.left }}</span>
                <span v-if="heroProgress.right" class="recent-hero__progress-right">
                  {{ heroProgress.right }}
                </span>
              </div>
              <div class="recent-hero__progress-track">
                <div
                  class="recent-hero__progress-fill"
                  :style="{ width: `${heroProgress.percent}%` }"
                />
              </div>
            </div>

            <div class="recent-hero__bottom">
              <span v-if="heroItem.episodeSort != null" class="recent-hero__ep">
                第 {{ heroItem.episodeSort }} 话
              </span>
              <button
                type="button"
                class="recent-hero__cta"
                :disabled="watchRoomLoading"
                @click.stop="onDirectPlay(heroItem)"
              >
                {{ watchRoomLoading ? '进入中…' : '继续观看' }}
              </button>
            </div>
          </div>
        </div>

        <!-- Hover 本地关键帧舞台（仅当本机已采集到关键帧时挂载） -->
        <div v-if="snapshotFrames.length" class="recent-hero__stage">
          <div
            v-for="(frame, idx) in snapshotFrames"
            :key="frame.url"
            class="recent-hero__slide"
            :class="{ 'is-active': idx === activeFrameIdx }"
          >
            <img :src="frame.url" :alt="heroItem.title" />
          </div>
          <div class="recent-hero__scrim" aria-hidden="true" />

          <span v-if="activeFrameTime" class="recent-hero__frame-time">
            {{ activeFrameTime }}
          </span>

          <div class="recent-hero__stage-bottom">
            <div class="recent-hero__stage-meta">
              <h3 class="recent-hero__stage-title" :title="heroItem.title">
                {{ heroItem.title }}
              </h3>
              <div class="recent-hero__stage-tags">
                <span v-if="heroItem.episodeSort != null" class="recent-hero__stage-tag">
                  第 {{ heroItem.episodeSort }} 话
                </span>
                <span v-if="heroStatusLabel" class="recent-hero__stage-tag">
                  {{ heroStatusLabel }}
                </span>
                <span class="recent-hero__stage-tag">{{ relativeTime(heroItem.time) }}</span>
              </div>
            </div>

            <div class="recent-hero__stage-actions">
              <button
                type="button"
                class="recent-hero__stage-collect"
                :class="{ 'is-collected': isHeroCollected }"
                :disabled="collectSaving"
                :title="isHeroCollected ? '取消追番' : '追番'"
                :aria-label="isHeroCollected ? '取消追番' : '追番'"
                @click.stop="onToggleCollect(heroItem)"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  :fill="isHeroCollected ? 'currentColor' : 'none'"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path
                    d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"
                  />
                </svg>
              </button>
              <button
                type="button"
                class="recent-hero__stage-play"
                :disabled="watchRoomLoading"
                title="继续观看"
                aria-label="继续观看"
                @click.stop="onDirectPlay(heroItem)"
              >
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <polygon points="7 4 20 12 7 20 7 4" />
                </svg>
              </button>
            </div>
          </div>

          <div v-if="snapshotFrames.length > 1" class="recent-hero__segments" aria-hidden="true">
            <div
              v-for="(_, idx) in snapshotFrames"
              :key="idx"
              class="recent-hero__seg"
              :class="{ 'is-done': idx <= activeFrameIdx }"
            >
              <div class="recent-hero__seg-fill" />
            </div>
          </div>
        </div>
      </article>

      <!-- 次级等宽历史网格 -->
      <div v-if="secondaryList.length" class="recent-secondary">
        <article
          v-for="item in secondaryList"
          :key="item.bangumiId"
          class="recent-mini"
          @click="goDetail(item.bangumiId)"
        >
          <div class="recent-mini__cover">
            <img
              :src="
                failedCovers[item.bangumiId]
                  ? defaultCover
                  : bangumiImage(item.cover) || defaultCover
              "
              :alt="item.title"
              loading="lazy"
              @error="failedCovers[item.bangumiId] = true"
            />
          </div>
          <div class="recent-mini__body">
            <div class="recent-mini__title" :title="item.title">{{ item.title }}</div>
            <div class="recent-mini__meta">
              <span v-if="item.episodeSort != null" class="recent-mini__ep">
                第 {{ item.episodeSort }} 话
              </span>
              <span class="recent-mini__time">{{ relativeTime(item.time) }}</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { PlayHistoryItem } from '@/utils/play-history'
import type { PropType } from 'vue'
import empty from '@/assets/images/empty.png'
import { bangumiImage } from '@/utils/bangumi-image'
import { getPlaySnapshots } from '@/utils/play-snapshots'
import { useLoginStore } from '@/stores/modules/login'
import { useUserAnimeStore } from '@/stores/modules/userAnime'
import { useWatchRoom } from '@/composables/useWatchRoom'
import { notify } from '@/utils/notify'
import { track } from '@/utils/track'

interface SnapshotPreviewFrame {
  url: string
  time: number
}

const router = useRouter()
const loginStore = useLoginStore()
const userAnimeStore = useUserAnimeStore()
const { roomLoading: watchRoomLoading, enterOrCreateRoom } = useWatchRoom()
const collectSaving = ref(false)

const props = defineProps({
  list: {
    type: Array as PropType<PlayHistoryItem[]>,
    default: () => [],
  },
})

const defaultCover = empty
const failedCovers = reactive<Record<number, boolean>>({})
const showAll = ref(false)
const rootRef = ref<HTMLElement>()
const secondaryDefault = ref(4)

const snapshotFrames = ref<SnapshotPreviewFrame[]>([])
const activeFrameIdx = ref(0)
let snapshotLoadToken = 0
let hoverCycleTimer: ReturnType<typeof setInterval> | null = null
let scrubCooldownUntil = 0

function syncDefaultCount(width: number) {
  secondaryDefault.value = width >= 1200 ? 6 : 4
}

let ro: ResizeObserver | null = null
let rafId = 0

onMounted(() => {
  if (rootRef.value) {
    syncDefaultCount(rootRef.value.clientWidth)
    ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w == null) return
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => syncDefaultCount(w))
    })
    ro.observe(rootRef.value)
  }
})

function revokeSnapshotUrls(frames: SnapshotPreviewFrame[]) {
  for (const frame of frames) {
    URL.revokeObjectURL(frame.url)
  }
}

function stopHoverCycle() {
  if (hoverCycleTimer) {
    clearInterval(hoverCycleTimer)
    hoverCycleTimer = null
  }
}

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  ro?.disconnect()
  ro = null
  stopHoverCycle()
  revokeSnapshotUrls(snapshotFrames.value)
})

const heroItem = computed(() => props.list[0] ?? null)

const heroAnimeRecord = computed(() => {
  const id = heroItem.value?.bangumiId
  return id ? userAnimeStore.itemsById[id] ?? null : null
})

const isHeroCollected = computed(() => Boolean(heroAnimeRecord.value))

const heroStatusLabel = computed(() => {
  const status = heroAnimeRecord.value?.status
  return status ? userAnimeStore.labelOf(status) : ''
})

/** 仅当存在有意义的分集名且不与「第 X 话」重复时展示 */
const heroSubTitle = computed(() => {
  const item = heroItem.value
  const raw = item?.episodeName?.trim()
  if (!raw) return ''
  if (item?.episodeSort != null) {
    const normalized = raw.replace(/\s+/g, '')
    if (normalized === `第${item.episodeSort}话` || normalized === `第${item.episodeSort}集`) {
      return ''
    }
  }
  return raw
})

/** 优先展示真实视频秒级进度，其次展示已记录的追番总集数进度 */
const heroProgress = computed(() => {
  const item = heroItem.value
  if (!item) return null

  const cur = item.currentTime ?? 0
  const dur = item.duration ?? 0
  const anime = heroAnimeRecord.value
  const totalEp = anime?.total_episodes ?? 0
  const watchedEp = item.episodeSort ?? anime?.watched_episode ?? 0

  if (dur > 0 && cur > 0) {
    const percent = Math.max(2, Math.min(100, Math.round((cur / dur) * 100)))
    return {
      left: `${formatClock(cur)} / ${formatClock(dur)}`,
      right: totalEp > 0 && watchedEp > 0 ? `${watchedEp} / ${totalEp} 话` : `${percent}%`,
      percent,
    }
  }

  if (totalEp > 0 && watchedEp > 0) {
    const percent = Math.max(4, Math.min(100, Math.round((watchedEp / totalEp) * 100)))
    return {
      left: heroStatusLabel.value || '观看进度',
      right: `${watchedEp} / ${totalEp} 话`,
      percent,
    }
  }

  return null
})

const activeFrameTime = computed(() => {
  const frame = snapshotFrames.value[activeFrameIdx.value]
  if (!frame || frame.time <= 0) return ''
  return formatClock(frame.time)
})

watch(
  () => [heroItem.value?.bangumiId, heroItem.value?.episodeSort] as const,
  async ([bangumiId, episodeSort]) => {
    const token = ++snapshotLoadToken
    stopHoverCycle()
    activeFrameIdx.value = 0
    if (!bangumiId) {
      revokeSnapshotUrls(snapshotFrames.value)
      snapshotFrames.value = []
      return
    }
    const frames = await getPlaySnapshots(bangumiId, episodeSort ?? null)
    if (token !== snapshotLoadToken) return
    const nextUrls = frames.map((f) => ({
      url: URL.createObjectURL(f.blob),
      time: f.time,
    }))
    const prev = snapshotFrames.value
    snapshotFrames.value = nextUrls
    revokeSnapshotUrls(prev)
  },
  { immediate: true },
)

const hasMore = computed(() => props.list.length > 1 + secondaryDefault.value)

const secondaryList = computed(() => {
  const rest = props.list.slice(1)
  return showAll.value ? rest : rest.slice(0, secondaryDefault.value)
})

function onHeroEnter() {
  if (snapshotFrames.value.length <= 1) return
  stopHoverCycle()
  hoverCycleTimer = setInterval(() => {
    if (Date.now() < scrubCooldownUntil) return
    const total = snapshotFrames.value.length
    if (total <= 1) return
    activeFrameIdx.value = (activeFrameIdx.value + 1) % total
  }, 2400)
}

function onHeroLeave() {
  stopHoverCycle()
  activeFrameIdx.value = 0
}

function onHeroMove(event: MouseEvent) {
  const total = snapshotFrames.value.length
  if (total <= 1) return
  const target = event.currentTarget as HTMLElement | null
  if (!target) return
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0) return
  const ratio = Math.max(0, Math.min(0.999, (event.clientX - rect.left) / rect.width))
  const idx = Math.floor(ratio * total)
  if (idx !== activeFrameIdx.value) {
    activeFrameIdx.value = idx
    scrubCooldownUntil = Date.now() + 2200
  }
}

function goDetail(id: number) {
  router.push('/detail/' + id)
}

async function onToggleCollect(item: PlayHistoryItem) {
  if (!loginStore.token) {
    loginStore.requestLogin()
    notify({ type: 'error', message: '您还没有登录' })
    return
  }
  if (collectSaving.value) return
  collectSaving.value = true
  try {
    if (isHeroCollected.value) {
      await userAnimeStore.cancel(item.bangumiId)
      track('home.recent.collect', { id: item.bangumiId, status: 'cancel' })
      notify({ type: 'success', title: '已取消追番' })
      return
    }
    await userAnimeStore.setStatus({
      bangumi_id: item.bangumiId,
      status: 'watching',
      title: item.title,
      name_cn: item.title,
      cover: item.cover || undefined,
      watched_episode: item.episodeSort ?? 0,
    })
    track('home.recent.collect', { id: item.bangumiId, status: 'watching' })
    notify({ type: 'success', title: '已加入追番' })
  } finally {
    collectSaving.value = false
  }
}

async function onDirectPlay(item: PlayHistoryItem) {
  const res = await enterOrCreateRoom({
    animeId: item.bangumiId,
    title: item.title,
    cover: item.cover,
    episodeSort: item.episodeSort ?? undefined,
  })
  if (res) {
    track('home.recent.watch', {
      id: item.bangumiId,
      mode: res.mode,
    })
  }
}

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

function relativeTime(time: number) {
  if (!time) return ''
  const diff = Date.now() - time
  const min = 60 * 1000
  const hour = 60 * min
  const day = 24 * hour
  if (diff < min) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / min)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  const d = new Date(time)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}
</script>

<style scoped lang="less">
.recent-play {
  container-type: inline-size;
  container-name: recent;
  margin-bottom: 28px;

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }

  &__heading {
    display: flex;
    align-items: baseline;
    gap: 12px;
    padding-left: 12px;
    border-left: 4px solid var(--primary-color);
  }

  &__title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 1px;
  }

  &__tip {
    font-size: 12px;
    color: var(--font-unactive-color);
  }

  &__toggle {
    padding: 4px 12px;
    border-radius: 999px;
    border: 1px solid var(--el-border-color-light);
    background: var(--aside-bg-color);
    color: var(--font-unactive-color);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    transition: color 0.2s, border-color 0.2s, background-color 0.2s;

    &:hover {
      color: var(--primary-color);
      border-color: var(--primary-color);
      background: rgba(104, 198, 189, 0.12);
    }
  }
}

.recent-layout {
  display: grid;
  grid-template-columns: minmax(300px, 360px) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;

  &--single {
    grid-template-columns: minmax(300px, 440px);

    .recent-hero {
      min-height: 162px;
    }
  }
}

.recent-hero {
  position: relative;
  min-width: 0;
  min-height: 0;
  height: 100%;
  max-height: 248px;
  border-radius: 14px;
  overflow: hidden;
  cursor: pointer;
  background: var(--aside-bg-color);
  border: 1px solid var(--el-border-color-light);
  box-sizing: border-box;
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.22s ease,
    box-shadow 0.24s ease;

  &:hover {
    transform: translateY(-2px);
    border-color: var(--primary-color);
    box-shadow: 0 12px 26px var(--shadow-color);
  }

  &__base {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    height: 100%;
    transition: opacity 0.26s ease, transform 0.3s cubic-bezier(0.22, 1, 0.36, 1);
  }

  &__media {
    position: relative;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--box-bg-color);

    img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
      object-fit: cover;
      transition: transform 0.35s ease;
    }
  }

  &:not(.has-frames):hover .recent-hero__media img {
    transform: scale(1.05);
  }

  &__media-fade {
    position: absolute;
    inset: 0;
    background: linear-gradient(90deg, transparent 58%, var(--aside-bg-color) 100%);
    pointer-events: none;
  }

  &__play-orb {
    position: absolute;
    left: 10px;
    bottom: 10px;
    width: 34px;
    height: 34px;
    border: none;
    border-radius: 50%;
    background: var(--primary-color);
    color: var(--on-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    box-shadow: 0 6px 14px rgba(0, 0, 0, 0.35);
    transition: transform 0.2s ease, filter 0.2s ease;

    &:hover:not(:disabled) {
      transform: scale(1.08);
      filter: brightness(1.06);
    }

    &:disabled {
      opacity: 0.65;
      cursor: wait;
    }
  }

  &__body {
    padding: 10px 14px 10px 10px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 4px;
    background: radial-gradient(circle at top right, rgba(104, 198, 189, 0.14), transparent 65%);
  }

  &__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  &__badge {
    font-size: 11px;
    font-weight: 700;
    line-height: 1.4;
    padding: 1px 8px;
    border-radius: 999px;
    color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &__time {
    font-size: 11px;
    line-height: 1.3;
    color: var(--font-unactive-color);
    white-space: nowrap;
  }

  &__headline {
    min-width: 0;
  }

  &__title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.28;
    color: var(--font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  &__sub {
    margin: 2px 0 0;
    font-size: 11px;
    line-height: 1.3;
    color: var(--font-unactive-color);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__progress {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  &__progress-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
    line-height: 1.25;
    color: var(--font-unactive-color);
  }

  &__progress-right {
    font-weight: 700;
    color: var(--primary-color);
    white-space: nowrap;
  }

  &__progress-track {
    height: 4px;
    border-radius: 999px;
    background: var(--surface-strong);
    overflow: hidden;
  }

  &__progress-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--primary-color);
    transition: width 0.25s ease;
  }

  &__bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--el-border-color-lighter);
  }

  &__ep {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 6px;
    color: var(--on-primary);
    background: var(--primary-color);
    flex-shrink: 0;
  }

  &__cta {
    padding: 3px 10px;
    margin-left: auto;
    border: none;
    border-radius: 999px;
    background: rgba(104, 198, 189, 0.14);
    color: var(--primary-color);
    font-size: 12px;
    font-weight: 700;
    line-height: 1.35;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.2s ease, color 0.2s ease;

    &:hover:not(:disabled) {
      background: var(--primary-color);
      color: var(--on-primary);
    }

    &:disabled {
      opacity: 0.65;
      cursor: wait;
    }
  }

  /* Hover 本地关键帧预览层（仅在支持悬停的桌面指针设备上触发） */
  &__stage {
    position: absolute;
    inset: 0;
    z-index: 2;
    opacity: 0;
    transform: scale(1.03);
    pointer-events: none;
    background: #10121e;
    transition: opacity 0.26s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
  }

  &__slide {
    position: absolute;
    inset: 0;
    opacity: 0;
    transform: scale(1.04);
    transition: opacity 0.38s ease, transform 2.2s ease-out;

    &.is-active {
      opacity: 1;
      transform: scale(1);
    }

    img {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: cover;
    }
  }

  &__scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      180deg,
      rgba(12, 14, 24, 0.42) 0%,
      rgba(12, 14, 24, 0.06) 36%,
      rgba(12, 14, 24, 0.2) 56%,
      rgba(12, 14, 24, 0.9) 100%
    );
    pointer-events: none;
  }

  &__frame-time {
    position: absolute;
    top: 10px;
    right: 12px;
    z-index: 3;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(16, 18, 30, 0.68);
    border: 1px solid rgba(255, 255, 255, 0.16);
    backdrop-filter: blur(8px);
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  &__stage-bottom {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 16px;
    z-index: 3;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 10px;
  }

  &__stage-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__stage-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.25;
    color: #ffffff;
    text-shadow: 0 2px 8px rgba(0, 0, 0, 0.6);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &__stage-tags {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }

  &__stage-tag {
    padding: 2px 7px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.16);
    border: 1px solid rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(6px);
    color: #ffffff;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.3;
  }

  &__stage-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    transform: translateY(6px);
    opacity: 0;
    transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1) 0.04s, opacity 0.22s ease 0.04s;
  }

  &__stage-collect {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.26);
    background: rgba(18, 20, 32, 0.68);
    backdrop-filter: blur(8px);
    color: #ffffff;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 0.18s ease, background-color 0.2s ease, border-color 0.2s ease,
      color 0.2s ease;

    &:hover:not(:disabled) {
      transform: scale(1.08);
      border-color: rgba(255, 92, 124, 0.6);
      color: #ff5c7c;
      background: rgba(255, 92, 124, 0.18);
    }

    &.is-collected {
      color: #ff5c7c;
      border-color: rgba(255, 92, 124, 0.6);
      background: rgba(255, 92, 124, 0.2);
    }

    &:disabled {
      opacity: 0.65;
      cursor: wait;
    }
  }

  &__stage-play {
    width: 42px;
    height: 42px;
    border: none;
    border-radius: 50%;
    background: var(--primary-color);
    color: var(--on-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    box-shadow: 0 8px 18px rgba(0, 0, 0, 0.38);
    transition: transform 0.18s ease, filter 0.18s ease;

    &:hover:not(:disabled) {
      transform: scale(1.08);
      filter: brightness(1.08);
    }

    &:disabled {
      opacity: 0.65;
      cursor: wait;
    }
  }

  &__segments {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 6px;
    z-index: 4;
    display: flex;
    gap: 4px;
  }

  &__seg {
    flex: 1;
    height: 3px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.26);
    overflow: hidden;

    &.is-done .recent-hero__seg-fill {
      width: 100%;
    }
  }

  &__seg-fill {
    height: 100%;
    width: 0;
    border-radius: 999px;
    background: var(--primary-color);
    transition: width 0.2s ease;
  }
}

@media (hover: hover) {
  .recent-hero.has-frames:hover {
    .recent-hero__base {
      opacity: 0;
      transform: scale(0.98);
      pointer-events: none;
    }

    .recent-hero__stage {
      opacity: 1;
      transform: scale(1);
      pointer-events: auto;
    }

    .recent-hero__stage-actions {
      transform: translateY(0);
      opacity: 1;
    }
  }
}

.recent-secondary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-content: start;
  min-width: 0;
}

.recent-mini {
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 10px;
  background: var(--aside-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  box-sizing: border-box;
  cursor: pointer;
  overflow: hidden;
  transition: transform 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;

  &:hover {
    transform: translateY(-2px);
    border-color: var(--primary-color);
    box-shadow: 0 6px 16px var(--shadow-color);

    .recent-mini__title {
      color: var(--primary-color);
    }
  }

  &__cover {
    width: 42px;
    height: 56px;
    border-radius: 6px;
    overflow: hidden;
    flex-shrink: 0;
    background: var(--box-bg-color);

    img {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: cover;
    }
  }

  &__body {
    flex: 1;
    min-width: 0;
    min-height: 52px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 6px;
  }

  &__title {
    font-size: 13px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color 0.2s;
  }

  &__meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  &__ep {
    font-size: 11px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 5px;
    color: var(--on-primary);
    background: var(--primary-color);
    flex-shrink: 0;
  }

  &__time {
    font-size: 11px;
    color: var(--font-unactive-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

@container recent (min-width: 1200px) {
  .recent-secondary {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container recent (max-width: 820px) {
  .recent-layout {
    grid-template-columns: 1fr;
  }
}

@container recent (max-width: 480px) {
  .recent-play__title {
    font-size: 18px;
  }

  .recent-hero__base {
    grid-template-columns: 104px minmax(0, 1fr);
  }

  .recent-secondary {
    grid-template-columns: 1fr;
  }
}
</style>
