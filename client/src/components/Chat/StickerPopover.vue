<template>
  <el-popover
    ref="popoverRef"
    placement="top-start"
    :width="336"
    trigger="click"
    popper-class="sticker-popover-popper"
    :disabled="disabled"
    @show="onPopoverShow"
    @hide="onPopoverHide"
  >
    <template #reference>
      <slot name="reference" />
    </template>

    <div class="sticker-panel">
      <div class="sticker-panel__head">
        <div class="sticker-panel__tabs">
          <button
            type="button"
            class="sticker-panel__tab"
            :class="{ 'is-active': activeTab === 'stickers' }"
            @click="activeTab = 'stickers'"
          >
            收藏表情
            <span class="sticker-panel__badge">{{ stickers.length }}/{{ MAX_STICKERS }}</span>
          </button>
          <button
            type="button"
            class="sticker-panel__tab"
            :class="{ 'is-active': activeTab === 'emoji' }"
            @click="activeTab = 'emoji'"
          >
            常用 Emoji
          </button>
        </div>
        <button
          v-if="activeTab === 'stickers' && stickers.length"
          type="button"
          class="sticker-panel__manage"
          :class="{ 'is-active': managing }"
          @click="managing = !managing"
        >
          {{ managing ? '完成' : '管理' }}
        </button>
      </div>

      <!-- 收藏表情网格（类似 QQ：首格为 + 添加，点击直接发送） -->
      <div v-if="activeTab === 'stickers'" class="sticker-panel__body">
        <div v-if="loading && !stickers.length" class="sticker-panel__loading">加载表情中…</div>
        <div v-else class="sticker-grid">
          <button
            type="button"
            class="sticker-add"
            :disabled="uploading || stickers.length >= MAX_STICKERS"
            title="从本地添加表情（支持静态图与 GIF）"
            @click="triggerAdd"
          >
            <span class="sticker-add__plus">{{ uploading ? '…' : '+' }}</span>
            <span class="sticker-add__text">{{ uploading ? '压缩中' : '添加' }}</span>
          </button>

          <div
            v-for="item in stickers"
            :key="item.id"
            class="sticker-tile"
            :class="{ 'is-managing': managing }"
            :title="managing ? '点击右上角删除' : '点击发送表情（右键删除）'"
            @click="onTileClick(item)"
            @contextmenu.prevent="removeSticker(item)"
          >
            <img :src="item.url" alt="收藏表情" loading="lazy" />
            <span v-if="item.mime_type === 'image/gif'" class="sticker-tile__gif">GIF</span>
            <button
              v-if="managing"
              type="button"
              class="sticker-tile__del"
              title="删除该表情"
              :disabled="deletingId === item.id"
              @click.stop="removeSticker(item)"
            >
              ×
            </button>
          </div>
        </div>
        <p v-if="!loading && !stickers.length" class="sticker-panel__tip">
          点击「+ 添加」上传本地图片/GIF，或在聊天图片上点击「存为表情」收藏
        </p>
      </div>

      <!-- 常用 Emoji 网格（点击插入输入框光标处） -->
      <div v-else class="sticker-panel__body">
        <div class="emoji-grid">
          <button
            v-for="ch in COMMON_EMOJIS"
            :key="ch"
            type="button"
            class="emoji-tile"
            @click="onEmojiClick(ch)"
          >
            {{ ch }}
          </button>
        </div>
      </div>

      <input
        ref="fileInputRef"
        class="sticker-panel__file"
        type="file"
        accept="image/*"
        multiple
        @change="onFileChange"
      />
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { deleteSticker, listStickers, uploadSticker, type UserSticker } from '@/api/chat'
import { useLoginStore } from '@/stores/modules/login'
import { compressSticker, imageExtOf } from '@/utils/image-compress'
import { notify } from '@/utils/notify'

const MAX_STICKERS = 60

const COMMON_EMOJIS = [
  '😀',
  '😄',
  '😂',
  '🤣',
  '😊',
  '😍',
  '🥰',
  '😘',
  '😋',
  '😎',
  '🤩',
  '🥳',
  '😏',
  '😌',
  '🥺',
  '😭',
  '😤',
  '😡',
  '🤯',
  '😱',
  '😳',
  '🤔',
  '🤭',
  '🤫',
  '😴',
  '🤤',
  '🤮',
  '🤡',
  '👻',
  '💀',
  '❤️',
  '💔',
  '🔥',
  '✨',
  '🎉',
  '👍',
  '👎',
  '👏',
  '🙏',
  '🤝',
  '💪',
  '👌',
  '✌️',
  '🫡',
  '🍿',
  '🎬',
  '🎵',
  '💯',
]

const props = defineProps<{
  disabled?: boolean
}>()

const emit = defineEmits<{
  'select-sticker': [url: string]
  'select-emoji': [emoji: string]
}>()

const loginStore = useLoginStore()

type PopoverHandle = {
  hide?: () => void
}

const popoverRef = ref<PopoverHandle | null>(null)
const open = ref(false)
const activeTab = ref<'stickers' | 'emoji'>('stickers')
const stickers = ref<UserSticker[]>([])
const loading = ref(false)
const uploading = ref(false)
const managing = ref(false)
const deletingId = ref('')
const loadedUserId = ref('')
const fileInputRef = ref<HTMLInputElement | null>(null)

async function loadStickers(force = false) {
  const uid = loginStore.userInfo?.user_id || ''
  if (!uid) {
    stickers.value = []
    loadedUserId.value = ''
    return
  }
  if (!force && loadedUserId.value === uid) return
  loading.value = true
  try {
    const list = await listStickers()
    stickers.value = Array.isArray(list) ? list : []
    loadedUserId.value = uid
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

function onPopoverShow() {
  open.value = true
  void loadStickers()
}

function onPopoverHide() {
  open.value = false
  managing.value = false
}

watch(
  () => loginStore.userInfo?.user_id,
  (uid) => {
    if (uid !== loadedUserId.value) {
      stickers.value = []
      loadedUserId.value = ''
      if (open.value && uid) void loadStickers(true)
    }
  },
)

function triggerAdd() {
  if (uploading.value || props.disabled) return
  fileInputRef.value?.click()
}

async function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return

  uploading.value = true
  let added = 0
  let dupCount = 0
  try {
    for (const file of files) {
      if (!file.type.startsWith('image/')) continue
      try {
        const compressed = await compressSticker(file)
        const saved = await uploadSticker(compressed, `sticker.${imageExtOf(compressed.type)}`)
        if (saved.duplicated) {
          dupCount += 1
        } else {
          added += 1
          prependSticker(saved)
        }
      } catch (err: any) {
        notify({
          type: 'error',
          title: '添加表情失败',
          message: err?.message || '请换一张图片重试',
        })
      }
    }
    if (added > 0) {
      notify({ type: 'success', title: `已添加 ${added} 个表情` })
    } else if (dupCount > 0) {
      notify({ type: 'info', title: '该表情已在收藏中' })
    }
  } finally {
    uploading.value = false
  }
}

function onTileClick(item: UserSticker) {
  if (managing.value) return
  emit('select-sticker', item.url)
  popoverRef.value?.hide?.()
}

function onEmojiClick(ch: string) {
  emit('select-emoji', ch)
}

async function removeSticker(item: UserSticker) {
  if (deletingId.value) return
  deletingId.value = item.id
  try {
    await deleteSticker(item.id)
    stickers.value = stickers.value.filter((s) => s.id !== item.id)
    if (!stickers.value.length) managing.value = false
    notify({ type: 'success', title: '已删除表情' })
  } catch {
    /* 拦截器已提示 */
  } finally {
    deletingId.value = ''
  }
}

function prependSticker(sticker: UserSticker) {
  const exists = stickers.value.some((s) => s.id === sticker.id)
  if (exists) return
  stickers.value = [sticker, ...stickers.value]
  const uid = loginStore.userInfo?.user_id || ''
  if (uid) loadedUserId.value = uid
}

defineExpose({
  refresh: () => loadStickers(true),
  prependSticker,
})
</script>

<style scoped lang="less">
.sticker-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--font-color);

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 6px;
    border-bottom: 1px solid rgba(104, 198, 189, 0.14);
  }

  &__tabs {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  &__tab {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--font-unactive-color);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s ease;

    &:hover {
      color: var(--font-color);
      background: rgba(104, 198, 189, 0.08);
    }

    &.is-active {
      color: var(--primary-color);
      background: rgba(104, 198, 189, 0.14);
    }
  }

  &__badge {
    font-size: 10px;
    font-weight: 500;
    opacity: 0.8;
  }

  &__manage {
    padding: 3px 8px;
    border: 1px solid rgba(104, 198, 189, 0.25);
    border-radius: 6px;
    background: transparent;
    color: var(--font-unactive-color);
    font-size: 11px;
    cursor: pointer;

    &:hover,
    &.is-active {
      color: var(--primary-color);
      border-color: var(--primary-color);
      background: rgba(104, 198, 189, 0.1);
    }
  }

  &__body {
    max-height: 256px;
    overflow-y: auto;
    padding: 2px;

    &::-webkit-scrollbar {
      width: 5px;
    }
    &::-webkit-scrollbar-thumb {
      background: var(--scrollbar-thumb);
      border-radius: 4px;
    }
  }

  &__loading {
    padding: 36px 0;
    text-align: center;
    font-size: 12px;
    color: var(--font-unactive-color);
  }

  &__tip {
    margin: 10px 4px 4px;
    font-size: 11px;
    line-height: 1.5;
    color: var(--font-unactive-color);
  }

  &__file {
    display: none;
  }
}

.sticker-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.sticker-add {
  aspect-ratio: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  border-radius: 10px;
  border: 1px dashed rgba(104, 198, 189, 0.45);
  background: rgba(104, 198, 189, 0.06);
  color: var(--primary-color);
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover:not(:disabled) {
    border-color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &__plus {
    font-size: 20px;
    line-height: 1;
    font-weight: 500;
  }

  &__text {
    font-size: 11px;
  }
}

.sticker-tile {
  position: relative;
  aspect-ratio: 1;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid rgba(104, 198, 189, 0.16);
  background: var(--surface-overlay);
  cursor: pointer;
  transition: transform 0.14s ease, border-color 0.14s ease;

  &:hover:not(.is-managing) {
    transform: scale(1.04);
    border-color: var(--primary-color);
  }

  img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    background: transparent;
  }

  &__gif {
    position: absolute;
    left: 4px;
    bottom: 4px;
    padding: 0 4px;
    border-radius: 4px;
    background: rgba(16, 18, 28, 0.72);
    color: #fff;
    font-size: 9px;
    font-weight: 700;
    line-height: 1.5;
    pointer-events: none;
  }

  &__del {
    position: absolute;
    top: 3px;
    right: 3px;
    width: 18px;
    height: 18px;
    padding: 0;
    border-radius: 50%;
    border: 0;
    background: var(--warning-color);
    color: #fff;
    font-size: 13px;
    line-height: 1;
    cursor: pointer;
    z-index: 2;

    &:disabled {
      opacity: 0.5;
    }
  }
}

.emoji-grid {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 4px;
}

.emoji-tile {
  aspect-ratio: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font-size: 20px;
  cursor: pointer;
  transition: background 0.12s ease, transform 0.12s ease;

  &:hover {
    background: rgba(104, 198, 189, 0.14);
    transform: scale(1.15);
  }
}
</style>
