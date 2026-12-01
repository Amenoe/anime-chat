<template>
  <div id="search" class="page search-page">
    <div class="search-sticky">
      <div class="search-bar">
        <el-input
          v-model="searchText"
          class="search-input"
          clearable
          placeholder="输入动漫名称，或直接选择排序/筛选条件搜索"
          @keyup.enter="onSearch"
          @clear="onClear"
        >
          <template #append>
            <el-button :icon="Search" :loading="loading" @click="onSearch" />
          </template>
        </el-input>
      </div>

      <div class="search-toolbar">
        <div class="toolbar-row">
          <span class="toolbar-label">排序</span>
          <el-radio-group v-model="sortMode" size="small" @change="onSortChange">
            <el-radio-button v-for="opt in sortOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </el-radio-button>
          </el-radio-group>
        </div>

        <div class="toolbar-row filters">
          <span class="toolbar-label">筛选</span>
          <el-select
            v-for="cat in tagCategories"
            :key="cat.key"
            v-model="selectedTags[cat.key]"
            clearable
            filterable
            :placeholder="cat.label"
            class="filter-chip"
            @change="onFilterChange"
          >
            <el-option v-for="tag in cat.options" :key="tag" :label="tag" :value="tag" />
          </el-select>
          <el-button v-if="hasActiveTags" size="small" class="filter-reset" @click="resetFilters">
            重置
          </el-button>
        </div>

        <p v-if="sortMode === 'date'" class="toolbar-hint">
          「发布日期」接口无对应 sort，当前对已返回结果按放送日前端排序
        </p>
      </div>
    </div>

    <div v-loading="loading" class="search-body">
      <transition name="search-fade" mode="out-in">
        <div v-if="loading && !searchList.length" key="skeleton" class="search-grid">
          <div v-for="n in 8" :key="n" class="anime-card anime-card--skeleton">
            <div class="anime-card__cover skeleton-block" />
            <div class="anime-card__name skeleton-line" />
          </div>
        </div>

        <div v-else-if="searched && !searchList.length" key="empty" class="search-empty">
          <el-empty description="没有找到相关动漫，换个关键词或标签试试" />
        </div>

        <div v-else-if="searchList.length" key="list" class="search-grid">
          <div
            v-for="item in displayList"
            :key="item.id"
            v-track="{ event: 'search.result.click', props: { id: item.id } }"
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
                  ) || defaultCover
                "
                :alt="item.name_cn || item.name"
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
            <div class="anime-card__meta">
              <span v-if="item.date">{{ item.date }}</span>
              <span v-if="item.rating?.rank">#{{ item.rating.rank }}</span>
            </div>
          </div>
        </div>

        <div v-else key="idle" class="search-empty">
          <el-empty description="输入关键词，或直接选择排序/筛选条件开始搜索" />
        </div>
      </transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Search } from '@element-plus/icons-vue'
import { searchAnime, type BangumiSearchSort } from '@/api/search'
import type { IBangumiSubject } from '@/api/types'
import { SEARCH_META_TAG_CATEGORIES } from '@/constants/bangumi-meta-tags'
import { track } from '@/utils/track'
import { bangumiImage } from '@/utils/bangumi-image'
import empty from '@/assets/images/empty.png'

defineOptions({ name: 'Search' })

type SortMode = BangumiSearchSort | 'date'

const defaultCover = empty
const tagCategories = SEARCH_META_TAG_CATEGORIES

const searchText = ref('')
const searchList = ref<IBangumiSubject[]>([])
const loading = ref(false)
const searched = ref(false)
const sortMode = ref<SortMode>('match')

/** 各分类下选中的公共标签（每类单选） */
const selectedTags = reactive(
  Object.fromEntries(SEARCH_META_TAG_CATEGORIES.map((c) => [c.key, ''])) as Record<string, string>,
)

const sortOptions: Array<{ label: string; value: SortMode }> = [
  { label: '最佳匹配', value: 'match' },
  { label: '最高排名', value: 'rank' },
  { label: '最多收藏', value: 'heat' },
  { label: '发布日期', value: 'date' },
]

const activeTagList = computed(() =>
  Object.values(selectedTags).filter((t): t is string => Boolean(t && t.trim())),
)

const hasActiveTags = computed(() => activeTagList.value.length > 0)

/** 发布日期为前端排序；其余走 Bangumi sort */
const displayList = computed(() => {
  if (sortMode.value !== 'date') return searchList.value
  return [...searchList.value].sort((a, b) => {
    const da = a.date || ''
    const db = b.date || ''
    if (!da && !db) return 0
    if (!da) return 1
    if (!db) return -1
    return db.localeCompare(da)
  })
})

let requestSeq = 0

function buildFilter() {
  const meta_tags = activeTagList.value
  return {
    type: [2],
    nsfw: false as boolean,
    ...(meta_tags.length ? { meta_tags } : {}),
    ...(sortMode.value === 'rank' ? { rank: ['>=1'] } : {}),
  }
}

function apiSort(keyword: string): BangumiSearchSort {
  if (sortMode.value === 'rank' || sortMode.value === 'heat') return sortMode.value
  // 无关键词时 match 无匹配目标，date 亦无官方 sort，统一用热度兜底
  return keyword ? 'match' : 'heat'
}

/** 有关键词、选中筛选标签或切换了非默认排序时均允许发起搜索 */
function canQuery() {
  return Boolean(searchText.value.trim()) || hasActiveTags.value || sortMode.value !== 'match'
}

/**
 * 执行搜索（不计数；与 `onSearch` 拆分以避免 `@click="onSearch"` 传入 MouseEvent 覆盖默认布尔参）。
 */
async function runSearch() {
  if (!canQuery()) {
    requestSeq += 1
    loading.value = false
    searchList.value = []
    searched.value = false
    return
  }

  const seq = ++requestSeq
  const keyword = searchText.value.trim()
  loading.value = true
  searched.value = true
  try {
    const res = await searchAnime({
      keyword,
      sort: apiSort(keyword),
      filter: buildFilter(),
      limit: 24,
      offset: 0,
    })
    if (seq !== requestSeq) return
    searchList.value = res.data ?? []
  } catch {
    if (seq !== requestSeq) return
    searchList.value = []
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

/** 主动发起搜索（按钮/回车）：请求前上报 `search.submit`（与 `ai.chat` 同口径，不记搜索词原文） */
async function onSearch() {
  if (canQuery()) {
    track('search.submit', {
      filtered: hasActiveTags.value || sortMode.value !== 'match',
    })
  }
  await runSearch()
}

function onClear() {
  searchText.value = ''
  if (canQuery()) {
    void runSearch()
    return
  }
  requestSeq += 1
  loading.value = false
  searchList.value = []
  searched.value = false
}

/** 切换排序直接触发搜索（或重排已有的发布日期结果）；回到完全默认且无条件时重置回空态 */
function onSortChange() {
  if (!canQuery()) {
    void runSearch()
    return
  }
  if (sortMode.value === 'date' && searched.value && searchList.value.length) return
  if (!searched.value) {
    track('search.submit', { filtered: true })
  }
  // 已有结果后换排序属于重发而不新算一次 search.submit，避免看板「AI 使用率」分母注水
  void runSearch()
}

/** 选择/清除筛选项直接触发搜索；清到无任何条件时重置回空态 */
function onFilterChange() {
  if (!canQuery()) {
    void runSearch()
    return
  }
  if (!searched.value) {
    track('search.submit', { filtered: true })
  }
  void runSearch()
}

/** 清空标签条件：若之前处于搜索态则刷新结果（或无条件时回到初始空态） */
function resetFilters() {
  for (const key of Object.keys(selectedTags)) {
    selectedTags[key] = ''
  }
  if (searched.value) {
    void runSearch()
  }
}

const router = useRouter()
const animeClick = (id: number) => {
  router.push('/detail/' + id)
}
</script>

<style scoped lang="less">
/* 固定在 main 可视区内：顶栏不滚，结果区独立滚动 */
.search-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-height: 100%;
  overflow: hidden;
  box-sizing: border-box;
}

.search-sticky {
  flex-shrink: 0;
}

.search-bar {
  display: flex;
  justify-content: center;
  margin-bottom: 16px;
}

.search-input {
  width: min(520px, 100%);
  height: 40px;
}

.search-toolbar {
  margin-bottom: 16px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--aside-bg-color);
  border: 1px solid rgba(104, 198, 189, 0.12);
}

.toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;

  & + & {
    margin-top: 12px;
  }
}

.toolbar-label {
  flex-shrink: 0;
  width: 36px;
  font-size: 13px;
  color: var(--font-unactive-color);
  border-left: 3px solid var(--primary-color);
  padding-left: 8px;
}

.filters {
  .filter-chip {
    width: 118px;
  }

  .filter-reset {
    margin-left: 4px;
  }
}

.toolbar-hint {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--font-unactive-color);
  line-height: 1.4;
}

.search-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding-bottom: 12px;
}

.search-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 16px;
  width: 100%;
}

.anime-card {
  cursor: pointer;
  transition: transform 0.3s ease, box-shadow 0.3s ease, opacity 0.25s ease;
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
    background: linear-gradient(transparent 55%, rgba(0, 0, 0, 0.65));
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
    padding: 8px 10px 2px;
    font-size: 13px;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    padding: 0 10px 10px;
    font-size: 11px;
    color: var(--font-unactive-color);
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

/* .skeleton-block / .skeleton-line 是全局样式（assets/css/app.less），首页共用 */

.search-empty {
  padding: 48px 0;
}

.search-fade-enter-active,
.search-fade-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}
.search-fade-enter-from,
.search-fade-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

@media (max-width: 768px) {
  .search-toolbar {
    padding: 12px;
  }
  .filters .filter-chip {
    width: calc(50% - 6px);
    min-width: 110px;
  }
}
</style>
