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
      <!-- 主推续看卡：最新观看的一部 -->
      <article v-if="heroItem" class="recent-hero" @click="goDetail(heroItem.bangumiId)">
        <div class="recent-hero__cover">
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
        </div>
        <div class="recent-hero__body">
          <div class="recent-hero__top">
            <span class="recent-hero__badge">上次观看</span>
            <span class="recent-hero__time">{{ relativeTime(heroItem.time) }}</span>
          </div>
          <h3 class="recent-hero__title" :title="heroItem.title">{{ heroItem.title }}</h3>
          <div class="recent-hero__bottom">
            <span v-if="heroItem.episodeSort != null" class="recent-hero__ep">
              第 {{ heroItem.episodeSort }} 话
            </span>
            <span class="recent-hero__cta">▶ 继续观看</span>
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

const router = useRouter()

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

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  ro?.disconnect()
  ro = null
})

const heroItem = computed(() => props.list[0] ?? null)

const hasMore = computed(() => props.list.length > 1 + secondaryDefault.value)

const secondaryList = computed(() => {
  const rest = props.list.slice(1)
  return showAll.value ? rest : rest.slice(0, secondaryDefault.value)
})

function goDetail(id: number) {
  router.push('/detail/' + id)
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
  grid-template-columns: minmax(290px, 340px) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;

  &--single {
    grid-template-columns: minmax(290px, 440px);
  }
}

.recent-hero {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px;
  min-width: 0;
  cursor: pointer;
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(104, 198, 189, 0.1), transparent 62%),
    var(--aside-bg-color);
  border: 1px solid var(--el-border-color-light);
  box-sizing: border-box;
  transition: transform 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;

  &:hover {
    transform: translateY(-2px);
    border-color: var(--primary-color);
    box-shadow: 0 8px 20px var(--shadow-color);
  }

  &__cover {
    width: 72px;
    height: 96px;
    border-radius: 10px;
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
    min-height: 92px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 8px;
  }

  &__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  &__badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &__time {
    font-size: 11px;
    color: var(--font-unactive-color);
    white-space: nowrap;
  }

  &__title {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    line-height: 1.35;
    color: var(--font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  &__bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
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
    font-size: 12px;
    font-weight: 600;
    color: var(--primary-color);
    white-space: nowrap;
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

  .recent-secondary {
    grid-template-columns: 1fr;
  }
}
</style>
