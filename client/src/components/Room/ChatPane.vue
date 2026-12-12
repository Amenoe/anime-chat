<template>
  <ChatPaneBase
    :messages="messages"
    :online-users="onlineUsers"
    :connected="connected"
    :group-id="groupId"
    :host-user-id="hostUserId"
    :self-mute="selfMute"
    can-transfer-host
    empty-text="还没有消息，来说点什么吧"
    @send="onSend"
    @send-media="onSendMedia"
  >
    <template #header-extra>
      <el-button size="small" text @click="copyRoomLink">复制链接</el-button>
    </template>
  </ChatPaneBase>
</template>

<script setup lang="ts">
import type { ChatReplyPreview } from '@/stores/types'
import { notify } from '@/utils/notify'
import { useRoomStore } from '@/stores/modules/room'
import ChatPaneBase from '@/components/Chat/ChatPaneBase.vue'
import { copyText, shareUrlOf } from '@/utils/share'

/** 放映室聊天：消息与在线成员都来自 room store，面板本身复用 ChatPaneBase */
const roomStore = useRoomStore()
const route = useRoute()
const router = useRouter()

const messages = computed(() => roomStore.messages)
const connected = computed(() => roomStore.connected)
const onlineUsers = computed(() => roomStore.onlineUsers)
const groupId = computed(() => roomStore.group?.group_id || '')
const hostUserId = computed(() => roomStore.group?.host_user_id || '')
const selfMute = computed(() => roomStore.selfMute)

function onSend(text: string, replyTo?: ChatReplyPreview | null) {
  if (!connected.value) {
    notify({ type: 'warning', title: '未连接放映室' })
    return
  }
  roomStore.sendMessage(text, 'text', replyTo)
}

function onSendMedia(message: string, type: 'image' | 'audio', replyTo?: ChatReplyPreview | null) {
  if (!connected.value) {
    notify({ type: 'warning', title: '未连接放映室' })
    return
  }
  roomStore.sendMessage(message, type, replyTo)
}

async function copyRoomLink() {
  const seasonId = String(route.params.seasonId || '')
  const url = shareUrlOf(router, { name: 'Room', params: { seasonId } })
  if (await copyText(url)) {
    notify({ type: 'success', title: '已复制放映室链接' })
    return
  }
  notify({
    type: 'error',
    title: '复制失败',
    message: '浏览器未允许访问剪贴板，请手动复制地址栏链接',
  })
}
</script>
