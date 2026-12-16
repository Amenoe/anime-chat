<template>
  <button
    type="button"
    class="announcement-btn"
    title="更新公告"
    aria-label="更新公告"
    @click="openDialog"
  >
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path
        d="M3 11v2a1 1 0 0 0 1 1h2.6l5.6 3.8A1 1 0 0 0 13.8 17V7a1 1 0 0 0-1.6-.8L6.6 10H4a1 1 0 0 0-1 1Z"
      />
      <path d="M17.5 8.8a4.5 4.5 0 0 1 0 6.4" />
      <path d="M20 6.5a8 8 0 0 1 0 11" />
    </svg>
    <span v-if="hasUnread" class="announcement-btn__dot" aria-hidden="true" />
  </button>

  <el-dialog
    v-model="visible"
    append-to-body
    align-center
    width="min(540px, 92vw)"
    class="announcement-dialog"
    :show-close="true"
  >
    <template #header>
      <div class="announcement-header">
        <span class="announcement-header__icon" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path
              d="M3 11v2a1 1 0 0 0 1 1h2.6l5.6 3.8A1 1 0 0 0 13.8 17V7a1 1 0 0 0-1.6-.8L6.6 10H4a1 1 0 0 0-1 1Z"
            />
            <path d="M17.5 8.8a4.5 4.5 0 0 1 0 6.4" />
          </svg>
        </span>
        <span class="announcement-header__title">更新公告</span>
        <span v-if="latestVersion" class="announcement-header__ver">{{ latestVersion }}</span>
      </div>
    </template>

    <div class="announcement-timeline">
      <section
        v-for="(entry, idx) in CHANGELOG_LIST"
        :key="entry.version"
        class="release-item"
        :class="{ 'is-latest': idx === 0 }"
      >
        <div class="release-item__rail" aria-hidden="true">
          <span class="release-item__dot" />
          <span v-if="idx < CHANGELOG_LIST.length - 1" class="release-item__line" />
        </div>

        <div class="release-item__card">
          <div class="release-item__head">
            <div class="release-item__left">
              <span class="release-item__ver">{{ entry.version }}</span>
              <h4 class="release-item__title">{{ entry.title }}</h4>
            </div>
            <span class="release-item__date">{{ entry.date }}</span>
          </div>

          <ul class="release-item__list">
            <li v-for="(item, itemIdx) in entry.items" :key="itemIdx" class="release-item__row">
              <span class="release-item__tag" :class="`release-item__tag--${item.tag}`">
                {{ CHANGELOG_TAG_LABEL[item.tag] }}
              </span>
              <span class="release-item__text">{{ item.text }}</span>
            </li>
          </ul>
        </div>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import {
  CHANGELOG_LIST,
  CHANGELOG_TAG_LABEL,
  LATEST_CHANGELOG_VERSION,
} from '@/constants/changelog'
import localCache from '@/utils/cache'

const LAST_READ_KEY = 'announcement:lastReadVersion'

const visible = ref(false)
const latestVersion = LATEST_CHANGELOG_VERSION
const lastReadVersion = ref<string>(String(localCache.getCache(LAST_READ_KEY) || ''))
const hasUnread = computed(() => Boolean(latestVersion) && lastReadVersion.value !== latestVersion)

function openDialog() {
  visible.value = true
  if (latestVersion && lastReadVersion.value !== latestVersion) {
    lastReadVersion.value = latestVersion
    localCache.setCache(LAST_READ_KEY, latestVersion)
  }
}
</script>

<style scoped lang="less">
.announcement-btn {
  position: relative;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--el-border-color-light);
  background: var(--aside-bg-color);
  color: var(--font-color);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
  transition: color 0.2s, border-color 0.2s, background-color 0.2s;

  &:hover {
    color: var(--primary-color);
    border-color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &__dot {
    position: absolute;
    top: -1px;
    right: -1px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--warning-color);
    box-shadow: 0 0 0 2px var(--bg-color);
  }
}

.announcement-header {
  display: flex;
  align-items: center;
  gap: 8px;

  &__icon {
    width: 28px;
    height: 28px;
    border-radius: 8px;
    background: rgba(104, 198, 189, 0.14);
    color: var(--primary-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  &__title {
    font-size: 16px;
    font-weight: 700;
    color: var(--font-color);
  }

  &__ver {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--primary-color);
    color: var(--on-primary);
  }
}

.announcement-timeline {
  max-height: 64vh;
  overflow-y: auto;
  padding: 4px 6px 6px 2px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.release-item {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  gap: 10px;

  &__rail {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 6px;
  }

  &__dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: var(--el-border-color);
    flex-shrink: 0;
  }

  &.is-latest .release-item__dot {
    background: var(--primary-color);
    box-shadow: 0 0 0 4px rgba(104, 198, 189, 0.2);
  }

  &__line {
    flex: 1;
    width: 2px;
    margin-top: 6px;
    margin-bottom: -18px;
    border-radius: 999px;
    background: var(--el-border-color-lighter);
  }

  &__card {
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--box-bg-color);
    border: 1px solid var(--el-border-color-lighter);
    min-width: 0;
  }

  &.is-latest .release-item__card {
    border-color: var(--el-border-color);
    background: linear-gradient(135deg, rgba(104, 198, 189, 0.08), transparent 58%),
      var(--box-bg-color);
  }

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
  }

  &__left {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  &__ver {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 6px;
    background: rgba(104, 198, 189, 0.14);
    color: var(--primary-color);
    flex-shrink: 0;
  }

  &.is-latest .release-item__ver {
    background: var(--primary-color);
    color: var(--on-primary);
  }

  &__title {
    margin: 0;
    font-size: 14px;
    font-weight: 700;
    color: var(--font-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__date {
    font-size: 11px;
    color: var(--font-unactive-color);
    white-space: nowrap;
    flex-shrink: 0;
  }

  &__list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  &__row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--font-color);
  }

  &__tag {
    margin-top: 2px;
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 11px;
    font-weight: 700;
    line-height: 1.4;
    flex-shrink: 0;

    &--feat {
      color: var(--primary-color);
      background: rgba(104, 198, 189, 0.15);
    }

    &--perf {
      color: #60a5fa;
      background: rgba(96, 165, 250, 0.15);
    }

    &--fix {
      color: #f59e0b;
      background: rgba(245, 158, 11, 0.16);
    }
  }

  &__text {
    flex: 1;
    min-width: 0;
  }
}

:global(html[data-theme='light']) .release-item__tag--perf {
  color: #2563eb;
  background: rgba(37, 99, 235, 0.12);
}

:global(html[data-theme='light']) .release-item__tag--fix {
  color: #b45309;
  background: rgba(217, 119, 6, 0.14);
}
</style>
