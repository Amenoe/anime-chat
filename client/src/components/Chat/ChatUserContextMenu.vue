<template>
  <Teleport to="body">
    <div
      v-if="visible && target"
      ref="menuRef"
      class="chat-ctx-menu"
      :style="menuStyle"
      @contextmenu.prevent
    >
      <div class="chat-ctx-menu__head">
        <el-avatar :size="28" :src="resolveAvatarUrl(target.avatar)">
          {{ (target.nickname || '?').slice(0, 1) }}
        </el-avatar>
        <div class="chat-ctx-menu__info">
          <div class="chat-ctx-menu__name">{{ target.nickname || '用户' }}</div>
          <div class="chat-ctx-menu__tags">
            <span v-if="target.isHost" class="chat-ctx-tag chat-ctx-tag--host">房主</span>
            <span v-if="target.isMuted" class="chat-ctx-tag chat-ctx-tag--muted">已禁言</span>
            <span v-if="!target.online" class="chat-ctx-tag">已离线</span>
          </div>
        </div>
      </div>

      <div class="chat-ctx-menu__divider" />

      <!-- 禁言 / 解禁 -->
      <template v-if="target.isMuted">
        <button
          type="button"
          class="chat-ctx-item"
          :disabled="submitting"
          @click="runAction('unmute')"
        >
          <span>解除禁言</span>
        </button>
      </template>
      <template v-else>
        <div class="chat-ctx-mute">
          <span class="chat-ctx-mute__label">禁言时长</span>
          <div class="chat-ctx-mute__pills">
            <button
              v-for="opt in MUTE_OPTIONS"
              :key="opt.minutes"
              type="button"
              class="chat-ctx-pill"
              :disabled="submitting"
              @click="runAction('mute', opt.minutes)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </template>

      <button
        type="button"
        class="chat-ctx-item chat-ctx-item--warn"
        :disabled="submitting"
        @click="openReasonDialog('kick')"
      >
        <span>踢出聊天室</span>
      </button>

      <button
        v-if="canTransferHost && target.online && !target.isHost"
        type="button"
        class="chat-ctx-item"
        :disabled="submitting"
        @click="runAction('transfer_host')"
      >
        <span>转让房主</span>
      </button>

      <template v-if="isRoot">
        <div class="chat-ctx-menu__divider" />
        <button
          type="button"
          class="chat-ctx-item chat-ctx-item--danger"
          :disabled="submitting"
          @click="openReasonDialog('ban')"
        >
          <span>全站封禁账号</span>
        </button>
      </template>
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogAction === 'ban' ? '全站封禁账号' : '踢出聊天室'"
      width="400px"
      append-to-body
      destroy-on-close
    >
      <p class="chat-ctx-dialog__desc">
        <template v-if="dialogAction === 'ban'">
          封禁
          <strong>{{ pendingTarget?.nickname || '该用户' }}</strong>
          后，其将立即被移出所有聊天室且无法继续登录或调用接口。
        </template>
        <template v-else>
          将
          <strong>{{ pendingTarget?.nickname || '该用户' }}</strong>
          移出当前聊天室，本场房间关闭前对方无法再次进入。
        </template>
      </p>
      <el-input
        v-model="reasonInput"
        maxlength="200"
        show-word-limit
        :placeholder="
          dialogAction === 'ban' ? '封禁原因（可选，默认：聊天室违规）' : '踢出原因（可选）'
        "
        @keyup.enter="confirmDialog"
      />
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button
          :type="dialogAction === 'ban' ? 'danger' : 'warning'"
          :loading="submitting"
          @click="confirmDialog"
        >
          {{ dialogAction === 'ban' ? '确认封禁' : '确认踢出' }}
        </el-button>
      </template>
    </el-dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { moderateRoomUser, type ModerationAction } from '@/api/chat'
import { resolveAvatarUrl } from '@/utils/avatar'
import { notify } from '@/utils/notify'

export type ModerationTarget = {
  userId: string
  nickname: string
  avatar?: string
  isHost: boolean
  isMuted: boolean
  online: boolean
}

const MUTE_OPTIONS = [
  { label: '5 分钟', minutes: 5 },
  { label: '30 分钟', minutes: 30 },
  { label: '2 小时', minutes: 120 },
  { label: '本场', minutes: 0 },
]

const props = defineProps<{
  visible: boolean
  x: number
  y: number
  groupId: string
  isRoot: boolean
  canTransferHost: boolean
  target: ModerationTarget | null
}>()

const emit = defineEmits<{
  close: []
}>()

const menuRef = ref<HTMLElement | null>(null)
const submitting = ref(false)
const dialogVisible = ref(false)
const dialogAction = ref<'kick' | 'ban'>('kick')
const pendingTarget = ref<ModerationTarget | null>(null)
const reasonInput = ref('')

const menuStyle = computed(() => {
  const menuW = 224
  const menuH = props.isRoot ? 248 : 200
  const maxX = typeof window !== 'undefined' ? window.innerWidth - menuW - 8 : props.x
  const maxY = typeof window !== 'undefined' ? window.innerHeight - menuH - 8 : props.y
  return {
    left: `${Math.max(8, Math.min(props.x, maxX))}px`,
    top: `${Math.max(8, Math.min(props.y, maxY))}px`,
  }
})

function onGlobalPointerDown(e: MouseEvent) {
  if (!props.visible) return
  if (menuRef.value && menuRef.value.contains(e.target as Node)) return
  emit('close')
}

function onGlobalKeydown(e: KeyboardEvent) {
  if (props.visible && e.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('mousedown', onGlobalPointerDown, true)
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onGlobalPointerDown, true)
  window.removeEventListener('keydown', onGlobalKeydown)
})

function openReasonDialog(action: 'kick' | 'ban') {
  if (!props.target) return
  pendingTarget.value = { ...props.target }
  dialogAction.value = action
  reasonInput.value = ''
  emit('close')
  dialogVisible.value = true
}

async function runAction(
  action: ModerationAction,
  durationMinutes?: number,
  targetOverride?: ModerationTarget,
  reason?: string,
) {
  const target = targetOverride || props.target
  if (!target || !props.groupId || submitting.value) return
  submitting.value = true
  try {
    await moderateRoomUser(props.groupId, {
      targetUserId: target.userId,
      action,
      durationMinutes,
      reason: reason?.trim() || undefined,
    })
    const successMap: Record<ModerationAction, string> = {
      mute: `已禁言 ${target.nickname}`,
      unmute: `已解除 ${target.nickname} 的禁言`,
      kick: `已将 ${target.nickname} 移出聊天室`,
      ban: `已封禁 ${target.nickname}`,
      transfer_host: `已将房主转让给 ${target.nickname}`,
    }
    notify({ type: 'success', title: successMap[action] })
    emit('close')
    dialogVisible.value = false
  } catch {
    /* 全局拦截器已提示错误 */
  } finally {
    submitting.value = false
  }
}

function confirmDialog() {
  if (!pendingTarget.value) return
  void runAction(dialogAction.value, undefined, pendingTarget.value, reasonInput.value)
}
</script>

<style scoped lang="less">
.chat-ctx-menu {
  position: fixed;
  z-index: 3200;
  width: 224px;
  padding: 8px;
  border-radius: 12px;
  background: var(--aside-bg-color);
  border: 1px solid rgba(104, 198, 189, 0.28);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36);
  color: var(--font-color);
  user-select: none;

  &__head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 4px 6px;
  }

  &__info {
    min-width: 0;
    flex: 1;
  }

  &__name {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 2px;
  }

  &__divider {
    height: 1px;
    margin: 6px 2px;
    background: rgba(104, 198, 189, 0.14);
  }
}

.chat-ctx-tag {
  font-size: 10px;
  padding: 0 5px;
  border-radius: 4px;
  background: rgba(128, 134, 154, 0.18);
  color: var(--font-unactive-color);

  &--host {
    background: rgba(104, 198, 189, 0.18);
    color: var(--primary-color);
  }

  &--muted {
    background: rgba(230, 162, 60, 0.18);
    color: #e6a23c;
  }
}

.chat-ctx-mute {
  padding: 4px 6px 6px;

  &__label {
    display: block;
    font-size: 11px;
    color: var(--font-unactive-color);
    margin-bottom: 6px;
  }

  &__pills {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 5px;
  }
}

.chat-ctx-pill {
  padding: 4px 6px;
  border-radius: 6px;
  border: 1px solid rgba(104, 198, 189, 0.25);
  background: var(--surface-overlay);
  color: var(--font-color);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;

  &:hover:not(:disabled) {
    border-color: var(--primary-color);
    color: var(--primary-color);
    background: rgba(104, 198, 189, 0.12);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.chat-ctx-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--font-color);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;

  &:hover:not(:disabled) {
    background: rgba(104, 198, 189, 0.12);
    color: var(--primary-color);
  }

  &--warn:hover:not(:disabled) {
    background: rgba(230, 162, 60, 0.14);
    color: #e6a23c;
  }

  &--danger {
    color: var(--warning-color);

    &:hover:not(:disabled) {
      background: rgba(224, 107, 107, 0.16);
      color: var(--warning-color);
    }
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.chat-ctx-dialog__desc {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--font-unactive-color);

  strong {
    color: var(--font-color);
  }
}
</style>
