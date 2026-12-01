import { defineStore } from 'pinia'
import { useLoginStore } from './login'

/** 侧边栏一项 */
export interface ISideItem {
  name: string
  routeName: string
  routePath: string
  icon: string
}

export const useRouteStore = defineStore('route', () => {
  const loginStore = useLoginStore()

  const baseList: ISideItem[] = [
    {
      name: '首页',
      routeName: 'Home',
      routePath: 'home',
      icon: 'HomeFilled',
    },
    {
      name: '搜索',
      routeName: 'Search',
      routePath: 'search',
      icon: 'Search',
    },
    {
      name: '番剧助手',
      routeName: 'Ai',
      routePath: 'ai',
      icon: 'MagicStick',
    },
    {
      name: '放映大厅',
      routeName: 'Rooms',
      routePath: 'rooms',
      icon: 'Film',
    },
    {
      name: '点播室',
      routeName: 'Vod',
      routePath: 'vod',
      icon: 'VideoPlay',
    },
    {
      name: '个人中心',
      routeName: 'User',
      routePath: 'user',
      icon: 'UserFilled',
    },
  ]

  /**
   * 管理看板入口仅对 `role === 'root'` 露出（体验收敛，非安全边界；
   * 后端由 AuthGuard('jwt') + RootGuard 判定，普通用户直访仍 403）。
   * 授权 root 后需重新登录以刷新本地 userInfo 缓存。
   */
  const ADMIN_ITEM: ISideItem = {
    name: '管理看板',
    routeName: 'Admin',
    routePath: 'admin',
    icon: 'DataAnalysis',
  }

  /** 必须是 computed：登录/登出会实时改变侧边栏，快照写法不会更新 */
  const routeList = computed<ISideItem[]>(() =>
    loginStore.userInfo?.role === 'root' ? [...baseList, ADMIN_ITEM] : baseList,
  )

  const getRoutePath = computed(() => routeList.value.map((r) => r.routePath))

  return { routeList, getRoutePath }
})
