<template>
  <div class="app-container">
    <!-- 桌面端：右侧头像 -->
    <AppHeader v-if="!isMobile" />
    <!-- 移动端：顶部导航栏 -->
    <header v-if="isMobile" class="mobile-nav">
      <span class="mobile-nav__brand">{{ WEB_NAME }}</span>
      <nav class="mobile-nav__links">
        <a
          v-for="{ name, routeName, routePath, icon } in sideList"
          :key="routeName"
          class="mobile-nav__link"
          :class="{ active: matchesSideRoute(routePath) }"
          :href="hrefOf(routeName)"
          @click="onMobileNavClick($event, routeName)"
        >
          <Icon :name="icon" />
          <span>{{ name }}</span>
        </a>
      </nav>
      <AnnouncementBell />
      <button
        type="button"
        class="mobile-nav__theme"
        :title="isDark ? '切换为亮色主题' : '切换为暗色主题'"
        :aria-label="isDark ? '切换为亮色主题' : '切换为暗色主题'"
        @click="toggleTheme"
      >
        <el-icon><Sunny v-if="isDark" /><Moon v-else /></el-icon>
      </button>
      <el-avatar class="mobile-nav__avatar" :size="28" :src="avatarUrl" @click="onAvatarClick" />
    </header>
    <!-- 桌面端：左侧边栏 -->
    <aside v-if="!isMobile" class="app-container__aside" :class="{ hide: !asideVisible }">
      <button
        type="button"
        class="aside-toggle"
        :class="{ collapsed: !asideVisible }"
        :title="asideVisible ? '收起侧边栏' : '展开侧边栏'"
        :aria-label="asideVisible ? '收起侧边栏' : '展开侧边栏'"
        @click="asideVisible = !asideVisible"
      >
        <el-icon class="aside-toggle__icon"><ArrowLeft /></el-icon>
      </button>
      <div class="aside-content">
        <div class="aside-track">
          <b class="animate__jello">{{ WEB_NAME }}</b>
          <AppAsideBar :side-list="sideList" />
        </div>
      </div>
    </aside>
    <main class="app-container__main" :class="{ 'app-container__main--mobile': isMobile }">
      <AppRouter />
    </main>
    <AppConfirmHost />
    <!-- 全局 AI 悬浮气泡：除 /ai 与全屏放映室外的页面都可用 -->
    <AiFab />
    <!-- 移动端登录/切换账号弹窗宿主（复用 AppHeader 的逻辑） -->
    <LoginDialog v-if="isMobile" ref="loginRef" />
  </div>
</template>

<script setup lang="ts">
import AppAsideBar from '@/layout/AppAsideBar.vue'
import AppRouter from '@/layout/AppRouter.vue'
import AppHeader from '@/layout/AppHeader.vue'
import AppConfirmHost from '@/components/AppConfirm/AppConfirmHost.vue'
import AiFab from '@/components/AiFab/AiFab.vue'
import LoginDialog from '@/components/Login/LoginDialog.vue'
import AnnouncementBell from '@/components/Announcement/AnnouncementBell.vue'
import { ArrowLeft, Moon, Sunny } from '@element-plus/icons-vue'
import { useRouteStore } from '@/stores/modules/route'
import { useLoginStore } from '@/stores/modules/login'
import { DEFAULT_AVATAR, resolveAvatarUrl } from '@/utils/avatar'
import { useLeaveRoomGuard } from '@/composables/useLeaveRoomGuard'
import { useTheme } from '@/composables/useTheme'

const WEB_NAME = import.meta.env.VITE_APP_TITLE
const routeStore = useRouteStore()
const loginStore = useLoginStore()
const { guardLeaveRoom } = useLeaveRoomGuard()
const { isDark, toggleTheme } = useTheme()
/*
 * 必须包一层 computed，不能写成 `const sideList = routeStore.routeList`：
 * Pinia 在那个写法下返回的是**当时的数组快照**，routeList 现在是按 role 计算的，
 * 登录/登出后侧边栏不会跟着变（「管理看板」永远不出现或永远不消失）。
 */
const sideList = computed(() => routeStore.routeList)
const router = useRouter()
const currentRoute = useRoute()

function matchesSideRoute(routePath: string): boolean {
  return currentRoute.path.split('/').includes(routePath)
}

/** 用真实 href：默认点击走 SPA（带离开确认），中键 / Cmd+点击可新开标签页 */
function hrefOf(routeName: string): string {
  return router.resolve({ name: routeName }).href
}

const mq = window.matchMedia('(max-width: 768px)')
const isMobile = ref(mq.matches)
const asideVisible = ref(!mq.matches)

const isLogin = computed(() => loginStore.token !== '')
const avatarUrl = computed(() => {
  if (!isLogin.value) return DEFAULT_AVATAR
  return resolveAvatarUrl(loginStore.userInfo?.avatar)
})

const loginRef = ref<InstanceType<typeof LoginDialog>>()

function onAvatarClick() {
  if (isLogin.value) {
    router.push('/user')
  } else {
    loginRef.value!.dialogVisible = true
  }
}

/** 移动端顶部导航也要走房间离开确认（与桌面侧边栏同一套守卫） */
async function onMobileNavClick(e: MouseEvent, routeName: string) {
  if (e.button === 1 || e.metaKey || e.ctrlKey || e.shiftKey) return
  e.preventDefault()
  const ok = await guardLeaveRoom()
  if (!ok) return
  router.push({ name: routeName })
}

watch(
  () => loginStore.loginPromptSeq,
  () => {
    if (isMobile.value && loginRef.value) {
      loginRef.value.dialogVisible = true
    }
  },
)

const onMqChange = (e: MediaQueryListEvent | MediaQueryList) => {
  isMobile.value = e.matches
  asideVisible.value = !e.matches
}
const onVisibilityChange = () => {
  if (document.visibilityState === 'visible' && loginStore.token) {
    void loginStore.syncUserInfo()
  }
}
onMounted(() => {
  mq.addEventListener('change', onMqChange)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onUnmounted(() => {
  mq.removeEventListener('change', onMqChange)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>
<style lang="less">
@import '~styles/app';
@import '~styles/common';
</style>
<style scoped lang="less">
@frameTop: 40px;
@slideDruation: 0.625s;

.app-container {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  background: var(--bg-color);
  color: var(--font-color);
  &__aside {
    position: relative;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    width: 280px;
    height: calc(100% - @frameTop*2);
    background: var(--aside-bg-color);
    border-radius: var(--df-radius);
    padding-left: @frameTop;
    box-sizing: border-box;
    animation: slide-in @slideDruation forwards;
    transition: width 0.28s cubic-bezier(0.22, 1, 0.36, 1);

    &.hide {
      width: 80px;

      .aside-track {
        opacity: 0;
        transform: translateX(-16px);
        pointer-events: none;
        transition: opacity 0.14s ease, transform 0.2s ease;
      }
    }

    .aside-content {
      flex: 1;
      width: 100%;
      min-width: 0;
      overflow: hidden;
    }

    .aside-track {
      width: 240px;
      box-sizing: border-box;
      transition: opacity 0.22s ease 0.06s, transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);

      & > b {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        padding-right: 16px;
        box-sizing: border-box;
        aspect-ratio: 2/1;
        font-size: 30px;
        white-space: nowrap;
        animation-duration: 1.25s;
        animation-delay: @slideDruation;
      }
    }

    .aside-toggle {
      position: absolute;
      top: 50%;
      right: 7px;
      transform: translateY(-50%);
      z-index: 3;
      width: 26px;
      height: 42px;
      padding: 0;
      border-radius: 10px;
      border: 1px solid var(--el-border-color-light);
      background: var(--surface-weak);
      color: var(--font-unactive-color);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: color 0.2s, border-color 0.2s, background-color 0.2s;

      &:hover {
        color: var(--primary-color);
        border-color: var(--primary-color);
        background: rgba(104, 198, 189, 0.14);
      }

      &__icon {
        font-size: 13px;
        transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
      }

      &.collapsed .aside-toggle__icon {
        transform: rotate(180deg);
      }
    }

    @keyframes slide-in {
      from {
        transform: translateX(-100%);
      }
      to {
        transform: translateX(-@frameTop);
      }
    }
  }
  &__main {
    /*
     * 卡片圆角。同时以变量下发给 .page —— 它用等高的上下透明边框给滚动条
     * 让位，否则滚动条滚到顶会被这里的圆角裁掉一块。
     * overflow: hidden 必须保留：路由上下滑动过渡要靠它把翻页裁在卡片内。
     */
    --main-radius: var(--df-radius);
    margin-top: @frameTop;
    margin-right: @frameTop;
    margin-bottom: @frameTop;
    box-sizing: border-box;
    height: calc(100% - @frameTop * 2);
    border-radius: var(--main-radius);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    position: relative;
    opacity: 0;
    animation: fade-in 1s @slideDruation forwards;
    @keyframes fade-in {
      to {
        opacity: 1;
      }
    }
    &--mobile {
      /* 移动端整屏铺满、无圆角，相应地 .page 也不用给滚动条让位 */
      --main-radius: 0;
      margin: 0;
      height: 100%;
      padding-top: 48px;
    }
  }
}

/* 移动端顶部导航栏 */
.mobile-nav {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 200;
  height: 48px;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 12px;
  background: var(--aside-bg-color);
  border-bottom: 1px solid rgba(104, 198, 189, 0.12);
  box-sizing: border-box;

  &__brand {
    flex-shrink: 0;
    font-size: 15px;
    font-weight: 700;
    color: var(--primary-color);
    margin-right: 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 72px;
  }

  &__links {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
  }

  &__link {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 13px;
    color: var(--font-unactive-color);
    text-decoration: none;
    white-space: nowrap;
    transition: color 0.2s, background 0.2s;

    i {
      width: 14px;
      height: 14px;
    }

    &.active,
    &.router-link-exact-active {
      color: var(--primary-color);
      background: rgba(104, 198, 189, 0.12);
    }
  }

  &__theme {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    padding: 0;
    border-radius: 50%;
    border: 1px solid var(--el-border-color-light);
    background: var(--surface-weak);
    color: var(--font-color);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: color 0.2s, border-color 0.2s, background-color 0.2s;

    &:hover {
      color: var(--primary-color);
      border-color: var(--primary-color);
      background: rgba(104, 198, 189, 0.14);
    }
  }

  &__avatar {
    flex-shrink: 0;
    margin-left: 4px;
    cursor: pointer;
    border: 2px solid transparent;
    transition: border-color 0.2s;

    &:hover {
      border-color: var(--primary-color);
    }
  }
}
</style>
