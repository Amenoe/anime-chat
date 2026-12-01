<template>
  <div ref="rootRef" class="weekly-timeline">
    <div class="weekly-timeline__header">
      <div class="weekly-timeline__heading">
        <span class="weekly-timeline__title">每日放送</span>
      </div>
      <button
        v-if="!loading && days.length > visibleCount"
        type="button"
        class="weekly-timeline__today-btn"
        :class="{ 'is-current': windowStartIndex === defaultStartIndex }"
        @click="jumpToToday"
      >
        回到今天
      </button>
    </div>

    <div
      v-if="loading && !calendarData.length"
      class="schedule-shell schedule-shell--skeleton"
      aria-hidden="true"
    >
      <div class="schedule-nav-slot">
        <div class="schedule-nav-btn is-disabled" />
      </div>
      <div class="schedule-viewport">
        <div class="schedule-track" :style="skeletonTrackStyle">
          <div v-for="n in visibleCount" :key="'skeleton-col-' + n" class="day-col">
            <div class="day-col__head">
              <div class="day-col__badge-wrap">
                <div class="tv-skeleton skeleton-line" />
                <div class="day-col__meta">
                  <span class="day-skeleton-date skeleton-line" />
                  <span class="day-skeleton-week skeleton-line" />
                </div>
              </div>
            </div>
            <div class="day-col__body">
              <div class="day-col__line" />
              <div v-for="m in 4" :key="m" class="schedule-row">
                <span class="schedule-row__dot" />
                <div class="schedule-card schedule-card--skeleton">
                  <span class="schedule-card__cover skeleton-block" />
                  <div class="schedule-card__info">
                    <span class="schedule-card__skel-title skeleton-line" />
                    <span class="schedule-card__skel-sub skeleton-line" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="schedule-nav-slot">
        <div class="schedule-nav-btn is-disabled" />
      </div>
    </div>

    <div v-else class="schedule-shell">
      <div class="schedule-nav-slot">
        <button
          type="button"
          class="schedule-nav-btn"
          :class="{ 'is-disabled': !canPrev }"
          :disabled="!canPrev"
          aria-label="查看前几天"
          @click="shiftDays(-1)"
        >
          <el-icon><ArrowLeft /></el-icon>
        </button>
      </div>

      <!-- 7 日水平滑动视口：整条轨道 translateX 平移，切换无闪烁 -->
      <div class="schedule-viewport">
        <div class="schedule-track" :style="trackStyle">
          <section v-for="day in days" :key="day.weekday.id" class="day-col">
            <header class="day-col__head">
              <div class="day-col__connector" />
              <div class="day-col__badge-wrap" :class="{ 'is-today': isToday(day.weekday.id) }">
                <svg
                  class="tv-icon"
                  :class="{ 'is-today': isToday(day.weekday.id) }"
                  viewBox="0 0 32 32"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M10 4L14 9M22 4L18 9"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                  />
                  <rect
                    x="4"
                    y="9"
                    width="24"
                    height="17"
                    rx="4.5"
                    :fill="
                      isToday(day.weekday.id) ? 'var(--tv-today-fill)' : 'var(--aside-bg-color)'
                    "
                    stroke="currentColor"
                    stroke-width="2"
                  />
                  <template v-if="moodOf(day.weekday.id) === 'calm'">
                    <path
                      d="M11 16H14M18 16H21M14 20H18"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                    />
                  </template>
                  <template v-else-if="moodOf(day.weekday.id) === 'smile'">
                    <path
                      d="M11 16C11.5 15 13.5 15 14 16M18 16C18.5 15 20.5 15 21 16M14 20C15 21 17 21 18 20"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                    />
                  </template>
                  <template v-else-if="moodOf(day.weekday.id) === 'happy'">
                    <circle cx="12.5" cy="16" r="1.3" fill="currentColor" />
                    <circle cx="19.5" cy="16" r="1.3" fill="currentColor" />
                    <path d="M14 19.5C14.8 21.2 17.2 21.2 18 19.5Z" fill="currentColor" />
                  </template>
                  <template v-else-if="moodOf(day.weekday.id) === 'wink'">
                    <path
                      d="M11 16L14 16M18 16C18.5 15 20.5 15 21 16M14 20C15 20.8 17 20.8 18 20"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                    />
                  </template>
                  <template v-else>
                    <circle cx="12.5" cy="16" r="1.2" fill="currentColor" />
                    <circle cx="19.5" cy="16" r="1.2" fill="currentColor" />
                    <path
                      d="M14.5 20H17.5"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                    />
                  </template>
                </svg>

                <div class="day-col__meta">
                  <div class="day-col__date-row">
                    <span class="day-col__date">{{ dateOf(day.weekday.id) }}</span>
                    <span v-if="isToday(day.weekday.id)" class="day-col__today-pill">今天</span>
                  </div>
                  <div class="day-col__weekday">
                    {{ shortWeekday(day.weekday.id, day.weekday.cn) }}
                  </div>
                </div>
              </div>
            </header>

            <!-- 空日摸鱼看板娘 -->
            <div v-if="!day.items.length" class="day-col__empty">
              <div class="day-col__dashed-line" />
              <img
                class="day-col__mascot"
                :src="emptyFishingMascot"
                alt="今日暂无新番更新的二次元看板娘插画"
                loading="lazy"
              />
              <p class="day-col__empty-text">今日暂无新番，摸鱼中~</p>
            </div>

            <!-- 按时刻分组的时间轴列表 -->
            <div v-else class="day-col__body">
              <div class="day-col__line" />
              <div class="day-col__scroll">
                <div
                  v-for="(slot, sIdx) in slotsOf(day.items)"
                  :key="slot.time || 'slot-' + sIdx"
                  class="slot-group"
                >
                  <div class="slot-group__head">
                    <span
                      class="slot-group__dot"
                      :class="{ 'is-today': isToday(day.weekday.id) }"
                    />
                    <span v-if="slot.time" class="slot-group__time">{{ slot.time }}</span>
                  </div>

                  <div class="slot-group__cards">
                    <article
                      v-for="item in slot.items"
                      :key="item.id"
                      class="schedule-card"
                      :class="{ 'schedule-card--paused': item.is_paused }"
                      @click="goDetail(item.id)"
                    >
                      <div class="schedule-card__cover">
                        <img
                          :src="
                            failedCovers[item.id] ? defaultCover : coverOf(item) || defaultCover
                          "
                          :alt="item.name_cn || item.name"
                          loading="lazy"
                          @error="failedCovers[item.id] = true"
                        />
                      </div>
                      <div class="schedule-card__info">
                        <h3 class="schedule-card__title" :title="item.name_cn || item.name">
                          {{ item.name_cn || item.name }}
                        </h3>
                        <div class="schedule-card__bottom">
                          <span
                            class="schedule-card__ep"
                            :class="{
                              'is-paused': item.is_paused,
                              'is-fallback': !item.episode_text,
                            }"
                          >
                            {{ metaOf(item) }}
                          </span>
                          <button
                            type="button"
                            class="schedule-card__fav"
                            :class="{ 'is-followed': isFollowed(item.id) }"
                            :disabled="pendingIds[item.id]"
                            :aria-label="isFollowed(item.id) ? '取消追番' : '加入追番'"
                            :title="isFollowed(item.id) ? '取消追番' : '加入追番'"
                            @click.stop="onToggleFollow(item)"
                          >
                            <svg
                              viewBox="0 0 24 24"
                              class="schedule-card__heart"
                              aria-hidden="true"
                            >
                              <path
                                d="M12 20.5s-7.2-4.6-9.4-8.8C1 8.6 2.6 4.8 6.3 4.2c2.2-.3 4.3.7 5.7 2.4 1.4-1.7 3.5-2.7 5.7-2.4 3.7.6 5.3 4.4 3.7 7.5-2.2 4.2-9.4 8.8-9.4 8.8z"
                              />
                            </svg>
                          </button>
                        </div>
                      </div>
                    </article>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>

      <div class="schedule-nav-slot">
        <button
          type="button"
          class="schedule-nav-btn"
          :class="{ 'is-disabled': !canNext }"
          :disabled="!canNext"
          aria-label="查看后几天"
          @click="shiftDays(1)"
        >
          <el-icon><ArrowRight /></el-icon>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, ArrowRight } from '@element-plus/icons-vue'
import type { IBangumiSubject, ICalendarItem } from '@/api/types'
import type { CSSProperties, PropType } from 'vue'
import empty from '@/assets/images/empty.png'
import emptyFishingMascot from '@/assets/images/empty-fishing-mascot.png'
import { bangumiImage } from '@/utils/bangumi-image'
import { useLoginStore } from '@/stores/modules/login'
import { useUserAnimeStore } from '@/stores/modules/userAnime'

const router = useRouter()
const loginStore = useLoginStore()
const userAnimeStore = useUserAnimeStore()

const props = defineProps({
  calendarData: {
    type: Array as PropType<ICalendarItem[]>,
    default: () => [],
  },
  loading: {
    type: Boolean,
    default: false,
  },
})

const defaultCover = empty
const failedCovers = reactive<Record<number, boolean>>({})
const pendingIds = reactive<Record<number, boolean>>({})
const rootRef = ref<HTMLElement>()
const visibleCount = ref(4)

function syncVisibleCount(width: number) {
  if (width >= 900) visibleCount.value = 4
  else if (width >= 640) visibleCount.value = 3
  else if (width >= 440) visibleCount.value = 2
  else visibleCount.value = 1
}

let ro: ResizeObserver | null = null
let rafId = 0

onMounted(() => {
  if (rootRef.value) {
    syncVisibleCount(rootRef.value.clientWidth)
    ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w == null) return
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => syncVisibleCount(w))
    })
    ro.observe(rootRef.value)
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  ro?.disconnect()
  ro = null
})

const todayId = (() => {
  const d = new Date().getDay()
  return d === 0 ? 7 : d
})()

const isToday = (weekdayId: number) => weekdayId === todayId

const days = computed(() => [...props.calendarData].sort((a, b) => a.weekday.id - b.weekday.id))

const defaultStartIndex = computed(() => {
  const total = days.value.length
  const count = visibleCount.value
  if (total <= count) return 0
  const idx = days.value.findIndex((d) => d.weekday.id === todayId)
  const target = idx >= 0 ? idx : todayId - 1
  return Math.max(0, Math.min(total - count, target - Math.floor(count / 2)))
})

const windowStartIndex = ref(Math.max(0, Math.min(3, todayId - 3)))

watch(
  [() => days.value.length, visibleCount],
  ([len]) => {
    if (len > 0) {
      windowStartIndex.value = defaultStartIndex.value
    }
  },
  { immediate: true },
)

const trackStyle = computed(
  () =>
    ({
      '--visible-cols': visibleCount.value,
      '--start-idx': windowStartIndex.value,
      '--col-gap': '14px',
    } as CSSProperties),
)

const skeletonTrackStyle = computed(
  () =>
    ({
      '--visible-cols': visibleCount.value,
      '--start-idx': 0,
      '--col-gap': '14px',
    } as CSSProperties),
)

const canPrev = computed(() => windowStartIndex.value > 0)
const canNext = computed(
  () => windowStartIndex.value < Math.max(0, days.value.length - visibleCount.value),
)

function shiftDays(delta: number) {
  const maxStart = Math.max(0, days.value.length - visibleCount.value)
  windowStartIndex.value = Math.max(0, Math.min(maxStart, windowStartIndex.value + delta))
}

function jumpToToday() {
  windowStartIndex.value = defaultStartIndex.value
}

const WEEKDAY_SHORT: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
}

function shortWeekday(weekdayId: number, fallback: string) {
  return WEEKDAY_SHORT[weekdayId] || fallback
}

function dateOf(weekdayId: number) {
  const now = new Date()
  const diff = weekdayId - todayId
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff)
  const m = String(target.getMonth() + 1).padStart(2, '0')
  const d = String(target.getDate()).padStart(2, '0')
  return `${m}-${d}`
}

const MOODS = ['sleepy', 'happy', 'excited', 'calm', 'smile', 'happy', 'wink'] as const
function moodOf(weekdayId: number) {
  return MOODS[(weekdayId - 1 + 7) % 7]
}

interface TimeSlot {
  time: string
  items: IBangumiSubject[]
}

/** 按精确播出时刻分组并升序排列；无时刻条目归入末尾 */
function slotsOf(items: IBangumiSubject[]): TimeSlot[] {
  const timed = new Map<string, IBangumiSubject[]>()
  const untimed: IBangumiSubject[] = []

  for (const item of items) {
    const t = item.air_time?.trim()
    if (t && /^\d{2}:\d{2}$/.test(t)) {
      const bucket = timed.get(t)
      if (bucket) bucket.push(item)
      else timed.set(t, [item])
    } else {
      untimed.push(item)
    }
  }

  const slots: TimeSlot[] = [...timed.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, list]) => ({ time, items: list }))

  if (untimed.length) {
    slots.push({
      time: slots.length > 0 ? '待定' : '',
      items: untimed,
    })
  }
  return slots
}

function coverOf(item: IBangumiSubject) {
  return bangumiImage(
    item.images?.common ||
      item.images?.medium ||
      item.images?.small ||
      item.images?.grid ||
      item.images?.large,
  )
}

function metaOf(item: IBangumiSubject) {
  if (item.episode_text) {
    return item.rating?.score
      ? `${item.episode_text} · ★${item.rating.score.toFixed(1)}`
      : item.episode_text
  }
  if (item.rating?.score) return `★ ${item.rating.score.toFixed(1)}`
  if (item.date) return item.date
  return '本季连载'
}

function isFollowed(bangumiId: number) {
  return Boolean(userAnimeStore.statusOf(bangumiId))
}

async function onToggleFollow(item: IBangumiSubject) {
  if (!loginStore.token) {
    loginStore.requestLogin()
    return
  }
  if (pendingIds[item.id]) return
  pendingIds[item.id] = true
  try {
    if (isFollowed(item.id)) {
      await userAnimeStore.cancel(item.id)
    } else {
      await userAnimeStore.setStatus({
        bangumi_id: item.id,
        status: 'watching',
        title: item.name,
        name_cn: item.name_cn,
        cover:
          item.images?.common || item.images?.large || item.images?.medium || item.images?.small,
        total_episodes: item.total_episodes || item.eps || 0,
      })
    }
  } catch {
    /* 拦截器已提示 */
  } finally {
    pendingIds[item.id] = false
  }
}

function goDetail(id: number) {
  router.push('/detail/' + id)
}
</script>

<style scoped lang="less">
.weekly-timeline {
  --tv-today-fill: rgba(104, 198, 189, 0.16);
  margin-bottom: 12px;

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 20px;
  }

  &__heading {
    display: flex;
    align-items: center;
    padding-left: 12px;
    border-left: 4px solid var(--primary-color);
  }

  &__title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 1px;
  }

  &__today-btn {
    padding: 5px 12px;
    border-radius: 999px;
    border: 1px solid var(--el-border-color-light);
    background: var(--aside-bg-color);
    color: var(--font-unactive-color);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: color 0.2s, border-color 0.2s, background-color 0.2s;

    &:hover,
    &.is-current {
      color: var(--primary-color);
      border-color: var(--primary-color);
      background: rgba(104, 198, 189, 0.12);
    }
  }
}

.schedule-shell {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.schedule-nav-slot {
  flex-shrink: 0;
  padding-top: 6px;
}

.schedule-nav-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--el-border-color-light);
  background: var(--aside-bg-color);
  color: var(--font-unactive-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s, background-color 0.2s, opacity 0.2s;

  &:hover:not(:disabled) {
    color: var(--primary-color);
    border-color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &.is-disabled,
  &:disabled {
    opacity: 0.3;
    cursor: default;
  }
}

.schedule-viewport {
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.schedule-track {
  display: flex;
  gap: var(--col-gap, 14px);
  transform: translateX(
    calc(-1 * var(--start-idx, 0) * (100% + var(--col-gap, 14px)) / var(--visible-cols, 4))
  );
  transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}

@media (prefers-reduced-motion: reduce) {
  .schedule-track {
    transition: none;
  }
}

.day-col {
  flex: 0 0
    calc((100% - var(--col-gap, 14px) * (var(--visible-cols, 4) - 1)) / var(--visible-cols, 4));
  min-width: 0;
  display: flex;
  flex-direction: column;

  &__head {
    position: relative;
    display: flex;
    align-items: center;
    padding-bottom: 14px;
    margin-bottom: 10px;
  }

  &__connector {
    position: absolute;
    left: 42px;
    right: 0;
    top: 18px;
    height: 1px;
    background: var(--el-border-color-lighter);
  }

  &__badge-wrap {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding-right: 8px;
    background: var(--box-bg-color);
  }

  &__meta {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  &__date-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  &__date {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: var(--font-unactive-color);
  }

  &__badge-wrap.is-today &__date {
    color: var(--primary-color);
    font-weight: 600;
  }

  &__today-pill {
    font-size: 10px;
    font-weight: 700;
    line-height: 1.4;
    padding: 0 6px;
    border-radius: 999px;
    background: var(--primary-color);
    color: var(--on-primary);
  }

  &__weekday {
    font-size: 15px;
    font-weight: 700;
    color: var(--font-color);
  }

  &__badge-wrap.is-today &__weekday {
    color: var(--primary-color);
  }

  &__body {
    position: relative;
    flex: 1;
    min-width: 0;
  }

  &__line {
    position: absolute;
    left: 9px;
    top: 8px;
    bottom: 12px;
    width: 1px;
    background: var(--el-border-color-lighter);
  }

  &__scroll {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-height: 450px;
    overflow-y: auto;
    padding-left: 18px;
    padding-right: 2px;
    scrollbar-width: none;

    &::-webkit-scrollbar {
      display: none;
    }
  }

  &__empty {
    position: relative;
    padding: 10px 8px 8px 22px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }

  &__dashed-line {
    position: absolute;
    left: 9px;
    top: 0;
    bottom: 0;
    border-left: 1px dashed var(--el-border-color);
  }

  &__mascot {
    width: 168px;
    max-width: 100%;
    height: auto;
    border-radius: 12px;
    object-fit: contain !important;
    margin-bottom: 10px;
    user-select: none;
  }

  &__empty-text {
    margin: 0;
    font-size: 12px;
    color: var(--font-unactive-color);
  }
}

:global(html[data-theme='light']) .day-col__mascot {
  mix-blend-mode: multiply;
}

.tv-icon {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  color: var(--font-unactive-color);

  &.is-today {
    color: var(--primary-color);
  }
}

.slot-group {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;

  &__head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 14px;
  }

  &__dot {
    position: absolute;
    left: -12px;
    top: 4px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--el-border-color);
    box-shadow: 0 0 0 4px var(--box-bg-color);

    &.is-today {
      background: var(--primary-color);
    }
  }

  &__time {
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--font-unactive-color);
    line-height: 1;
  }

  &__cards {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
}

.schedule-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
  border-radius: 10px;
  background: var(--aside-bg-color);
  border: 1px solid transparent;
  cursor: pointer;
  transition: border-color 0.2s, box-shadow 0.2s;
  min-width: 0;

  &:hover {
    border-color: var(--el-border-color);
    box-shadow: 0 4px 12px var(--shadow-color);

    .schedule-card__title {
      color: var(--primary-color);
    }
  }

  &--paused {
    border-color: var(--el-border-color-lighter);
    opacity: 0.78;

    .schedule-card__cover img {
      filter: grayscale(1);
      opacity: 0.65;
    }

    .schedule-card__title {
      color: var(--font-unactive-color);
    }
  }

  &__cover {
    width: 46px;
    height: 46px;
    border-radius: 8px;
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

  &__info {
    flex: 1;
    min-width: 0;
    min-height: 46px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }

  &__title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color 0.2s;
  }

  &__bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  &__ep {
    font-size: 12px;
    font-weight: 600;
    color: var(--primary-color);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;

    &.is-paused,
    &.is-fallback {
      font-weight: 500;
      color: var(--font-unactive-color);
    }
  }

  &__fav {
    width: 24px;
    height: 24px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--font-unactive-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    transition: color 0.2s, background-color 0.2s, transform 0.2s;

    &:hover {
      color: var(--warning-color);
      background: rgba(224, 107, 107, 0.12);
    }

    &.is-followed {
      color: var(--warning-color);

      .schedule-card__heart {
        fill: currentColor;
      }
    }

    &:disabled {
      opacity: 0.5;
      cursor: default;
    }
  }

  &__heart {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.9;
    stroke-linejoin: round;
  }

  &--skeleton {
    pointer-events: none;
    cursor: default;
  }

  &__skel-title {
    height: 13px;
    width: 85%;
    margin: 2px 0 0;
  }

  &__skel-sub {
    height: 11px;
    width: 48%;
    margin: 0 0 2px;
  }
}

.schedule-row {
  position: relative;
  min-width: 0;

  &__dot {
    position: absolute;
    left: -12px;
    top: 50%;
    transform: translateY(-50%);
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--el-border-color);
    box-shadow: 0 0 0 4px var(--box-bg-color);
  }
}

.tv-skeleton {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  margin: 0;
}

.day-skeleton-date {
  width: 42px;
  height: 11px;
  margin: 0 0 4px;
}

.day-skeleton-week {
  width: 32px;
  height: 14px;
  margin: 0;
}

@media (max-width: 640px) {
  .weekly-timeline__title {
    font-size: 18px;
  }

  .day-col__connector {
    display: none;
  }
}
</style>
