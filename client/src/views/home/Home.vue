<template>
  <div id="home" class="page">
    <RecentPlay v-if="recentList.length" :list="recentList" />
    <LiveRooms v-if="liveRooms.length" :list="liveRooms" />
    <HomeList
      title="热门推荐"
      :list-data="hots"
      :loading="hotsLoading"
      empty-text="暂无热门推荐，稍后再来看看吧~"
      retryable
      @retry="homeStore.fetchHotAction()"
    />
    <WeeklyTimeline :calendar-data="calendar" :loading="calendarLoading" />
  </div>
</template>

<script setup lang="ts">
import { useHomeStore } from '@/stores/modules/home'
import { useLoginStore } from '@/stores/modules/login'
import { useUserAnimeStore } from '@/stores/modules/userAnime'
import HomeList from './components/HomeList.vue'
import WeeklyTimeline from './components/WeeklyTimeline.vue'
import RecentPlay from './components/RecentPlay.vue'
import LiveRooms from './components/LiveRooms.vue'
import { getPlayHistory, syncPlayHistory } from '@/utils/play-history'
import { listPublicRooms, type PublicRoomItem } from '@/api/room'

const homeStore = useHomeStore()
const loginStore = useLoginStore()
const userAnimeStore = useUserAnimeStore()
homeStore.homeDataAction()

const hots = computed(() => homeStore.hots)
const calendar = computed(() => homeStore.calendar)
const hotsLoading = computed(() => homeStore.hotsLoading)
const calendarLoading = computed(() => homeStore.calendarLoading)
const recentList = ref(getPlayHistory())
const liveRooms = ref<PublicRoomItem[]>([])

onMounted(() => {
  recentList.value = getPlayHistory()
  if (loginStore.token) {
    void userAnimeStore.ensureStatusIndex().catch(() => undefined)
    void syncPlayHistory().then((rows) => {
      recentList.value = rows
    })
  }
  void listPublicRooms({ limit: 10 })
    .then((rows) => {
      liveRooms.value = rows || []
    })
    .catch(() => {
      liveRooms.value = []
    })
})

watch(
  () => loginStore.userInfo?.user_id,
  (uid, prevUid) => {
    if (!uid) {
      recentList.value = []
      return
    }
    if (uid !== prevUid) {
      recentList.value = getPlayHistory(uid)
      void userAnimeStore.ensureStatusIndex(true).catch(() => undefined)
      void syncPlayHistory(true, uid).then((rows) => {
        recentList.value = rows
      })
    }
  },
)
</script>

<style scoped lang="less">
@import '~styles/page';
</style>
