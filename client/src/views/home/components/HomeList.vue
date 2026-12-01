<template>
  <div class="home-list">
    <div class="home-list__header">
      <span class="home-list__title">{{ title }}</span>
    </div>
    <div
      v-if="loading && !listData.length"
      ref="gridRef"
      class="home-list__grid"
      aria-hidden="true"
    >
      <div v-for="n in skeletonCount" :key="n" class="anime-card anime-card--skeleton">
        <div class="anime-card__cover skeleton-block" />
        <div class="anime-card__skeleton-name skeleton-line" />
      </div>
    </div>
    <div v-else-if="visibleList.length" ref="gridRef" class="home-list__grid">
      <div
        v-for="item in visibleList"
        :key="item.id"
        class="anime-card"
        @click="animeClick(item.id)"
      >
        <div class="anime-card__cover">
          <img
            :src="
              bangumiImage(
                item.images?.common ||
                  item.images?.large ||
                  item.images?.medium ||
                  item.images?.small,
              )
            "
            alt=""
            loading="lazy"
          />
          <div class="anime-card__overlay">
            <span v-if="item.rating?.score" class="anime-card__score">
              {{ item.rating.score.toFixed(1) }}
            </span>
          </div>
        </div>
        <div class="anime-card__name" :title="item.name_cn || item.name">
          {{ item.name_cn || item.name }}
        </div>
      </div>
    </div>
    <div v-else class="home-list__empty">
      <img
        class="home-list__empty-mascot"
        :src="emptyFishingMascot"
        alt="暂无数据的二次元看板娘插画"
        loading="lazy"
      />
      <p class="home-list__empty-text">{{ emptyText }}</p>
      <button v-if="retryable" type="button" class="home-list__retry" @click="emit('retry')">
        重新加载
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { IBangumiSubject } from '@/api/types'
import type { PropType } from 'vue'
import emptyFishingMascot from '@/assets/images/empty-fishing-mascot.png'
import { bangumiImage } from '@/utils/bangumi-image'

const router = useRouter()

const props = defineProps({
  title: {
    type: String,
    default: '',
  },
  listData: {
    type: Array as PropType<IBangumiSubject[]>,
    default: () => [],
  },
  loading: {
    type: Boolean,
    default: false,
  },
  emptyText: {
    type: String,
    default: '暂无推荐数据',
  },
  retryable: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits<{ retry: [] }>()

const gridRef = ref<HTMLElement>()
const cols = ref(5)

function calcCols(width: number) {
  if (width <= 0) return
  if (window.innerWidth <= 480) {
    cols.value = 3
    return
  }
  const minCard = window.innerWidth <= 768 ? 120 : 140
  const gap = window.innerWidth <= 768 ? 10 : 16
  cols.value = Math.max(1, Math.floor((width + gap) / (minCard + gap)))
}

let ro: ResizeObserver | null = null
let rafId = 0

function observeGrid(el?: HTMLElement) {
  ro?.disconnect()
  ro = null
  if (!el) return
  calcCols(el.clientWidth)
  ro = new ResizeObserver((entries) => {
    const w = entries[0]?.contentRect.width
    if (w == null) return
    cancelAnimationFrame(rafId)
    rafId = requestAnimationFrame(() => calcCols(w))
  })
  ro.observe(el)
}

watch(
  gridRef,
  (el) => {
    observeGrid(el)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId)
  ro?.disconnect()
  ro = null
})

const skeletonCount = computed(() => cols.value * 2)

/** 按当前每行列数对齐整行（目标 2 行），杜绝最后一行出现落单卡片 */
const visibleList = computed(() => {
  const list = props.listData
  const c = cols.value
  if (!list.length) return []
  const target = c * 2
  if (list.length >= target) {
    return list.slice(0, target)
  }
  const fullRows = Math.floor(list.length / c) * c
  return fullRows > 0 ? list.slice(0, fullRows) : list
})

const animeClick = (id: number) => {
  router.push('/detail/' + id)
}
</script>

<style scoped lang="less">
.home-list {
  margin-bottom: 32px;

  &__header {
    display: flex;
    align-items: center;
    margin-bottom: 16px;
    padding-left: 12px;
    border-left: 4px solid var(--primary-color);
  }

  &__title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 1px;
  }

  &__grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 16px;
  }

  &__empty {
    padding: 28px 20px;
    border-radius: 12px;
    background: var(--aside-bg-color);
    border: 1px dashed var(--el-border-color);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    text-align: center;
  }

  &__empty-mascot {
    width: 148px;
    max-width: 100%;
    height: auto;
    border-radius: 12px;
    object-fit: contain !important;
    user-select: none;
  }

  &__empty-text {
    margin: 0;
    font-size: 13px;
    color: var(--font-unactive-color);
  }

  &__retry {
    border: none;
    border-radius: 8px;
    padding: 8px 18px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    background: var(--primary-color);
    color: var(--on-primary);
    transition: opacity 0.2s, transform 0.2s;

    &:hover {
      opacity: 0.9;
      transform: translateY(-1px);
    }
  }
}

:global(html[data-theme='light']) .home-list__empty-mascot {
  mix-blend-mode: multiply;
}

.anime-card {
  cursor: pointer;
  transition: transform 0.3s ease, box-shadow 0.3s ease;
  border-radius: 10px;
  overflow: hidden;
  background: var(--aside-bg-color);

  &:hover {
    transform: scale(1.05) translateY(-4px);
    box-shadow: 0 0 20px rgba(104, 198, 189, 0.35);
  }

  &__cover {
    position: relative;
    width: 100%;
    aspect-ratio: 3 / 4;
    overflow: hidden;

    img {
      width: 100%;
      height: 100%;
      display: block;
      object-fit: cover;
    }
  }

  &__overlay {
    position: absolute;
    inset: 0;
    background: linear-gradient(0deg, rgba(0, 0, 0, 0.7) 0%, transparent 50%);
    pointer-events: none;
    display: flex;
    align-items: flex-end;
    justify-content: flex-end;
    padding: 8px;
  }

  &__score {
    background: var(--primary-color);
    color: var(--on-primary);
    font-size: 12px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 4px;
  }

  &__name {
    padding: 8px 10px;
    font-size: 13px;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--font-color);
  }

  /* 骨架卡片：占位条与真实卡片的名字区高度接近，加载完成时不跳动 */
  &__skeleton-name {
    height: 14px;
    margin: 12px 10px;
  }

  &--skeleton {
    pointer-events: none;
    cursor: default;

    &:hover {
      transform: none;
      box-shadow: none;
    }
  }
}

@media (max-width: 768px) {
  .home-list__grid {
    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
    gap: 10px;
  }
  .home-list__title {
    font-size: 18px;
  }
}

@media (max-width: 480px) {
  .home-list__grid {
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
}
</style>
