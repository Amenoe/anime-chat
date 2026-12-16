<template>
  <div id="user" class="page">
    <template v-if="isLogin">
      <div class="user-shell">
        <!-- ── 1. 暮夜全景影院头图 Hero ───────────────────────────── -->
        <section class="user-hero" :style="{ '--hero-bg': `url(${userHeroBanner})` }">
          <div class="user-hero__bg" aria-hidden="true" />
          <div class="user-hero__scrim" aria-hidden="true" />

          <div class="user-hero__content">
            <div class="user-hero__identity">
              <el-upload
                class="hero-avatar-upload"
                :show-file-list="false"
                :auto-upload="false"
                accept="image/jpeg,image/png,image/gif,image/webp,.jpg,.jpeg,.png,.gif,.webp"
                :disabled="uploading"
                :on-change="onAvatarChange"
              >
                <div class="hero-avatar-btn" title="点击更换头像">
                  <el-avatar :size="86" :src="currentAvatar" class="hero-avatar-btn__img" />
                  <span class="hero-avatar-btn__mask">
                    <el-icon><Camera /></el-icon>
                  </span>
                  <span class="hero-avatar-btn__badge" aria-hidden="true">
                    <el-icon><Camera /></el-icon>
                  </span>
                </div>
              </el-upload>

              <div class="user-hero__info">
                <div class="user-hero__title-row">
                  <h1 class="user-hero__name">{{ userInfo?.nickname || userInfo?.username }}</h1>
                  <span class="role-pill" :class="{ 'role-pill--root': userInfo?.role === 'root' }">
                    {{ roleLabel }}
                  </span>
                  <button
                    v-if="!hasPassword"
                    type="button"
                    class="guest-pill"
                    @click="switchTab('update')"
                  >
                    游客 · 未设密码
                  </button>
                </div>

                <div class="user-hero__meta">
                  <span>@{{ userInfo?.username }}</span>
                  <span class="meta-dot">·</span>
                  <span>ID: {{ userInfo?.user_id }}</span>
                  <template v-if="joinDateText">
                    <span class="meta-dot">·</span>
                    <span>加入于 {{ joinDateText }}</span>
                  </template>
                </div>

                <div class="user-hero__stats">
                  <button type="button" class="stat-chip" @click="jumpCollectionFilter('watching')">
                    <strong>{{ countByStatus.watching }}</strong>
                    <span>在看</span>
                  </button>
                  <span class="stat-sep">/</span>
                  <button type="button" class="stat-chip" @click="jumpCollectionFilter('wish')">
                    <strong>{{ countByStatus.wish }}</strong>
                    <span>想看</span>
                  </button>
                  <span class="stat-sep">/</span>
                  <button type="button" class="stat-chip" @click="jumpCollectionFilter('done')">
                    <strong>{{ countByStatus.done }}</strong>
                    <span>看完</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- 右下角毛玻璃续播浮卡（严格读本地近 30 天真实播放记录） -->
            <div v-if="latestPlay" class="hero-resume">
              <img
                class="hero-resume__cover"
                :src="bangumiImage(latestPlay.cover) || defaultCover"
                :alt="latestPlay.title"
                @click="goDetail(latestPlay.bangumiId)"
              />
              <div class="hero-resume__meta" @click="goDetail(latestPlay.bangumiId)">
                <span class="hero-resume__kicker">
                  上次观看 · {{ formatRelativeTime(latestPlay.time) }}
                </span>
                <strong class="hero-resume__title">{{ latestPlay.title }}</strong>
                <span class="hero-resume__ep">
                  {{ formatHistoryEpisode(latestPlay) }}
                </span>
              </div>
              <button
                type="button"
                class="hero-resume__play"
                :disabled="watchRoomLoading"
                title="继续放映"
                aria-label="继续放映"
                @click="onResumeHistory(latestPlay)"
              >
                <el-icon><VideoPlay /></el-icon>
              </button>
            </div>
            <div v-else class="hero-resume hero-resume--empty">
              <div class="hero-resume__meta">
                <span class="hero-resume__kicker">近 30 天观影足迹</span>
                <strong class="hero-resume__title">暂无最近播放记录</strong>
                <span class="hero-resume__ep">选一部喜欢的番开启一起看吧</span>
              </div>
              <el-button size="small" type="primary" round @click="router.push('/home')">
                逛逛首页
              </el-button>
            </div>
          </div>
        </section>

        <!-- ── 2. 全宽胶囊工具条 ────────────────────────────────── -->
        <div class="user-toolbar">
          <nav class="toolbar-tabs" aria-label="个人中心导航">
            <button
              type="button"
              class="toolbar-tab"
              :class="{ 'is-active': activeName === 'collection' }"
              @click="switchTab('collection')"
            >
              <el-icon><Star /></el-icon>
              <span>我的追番</span>
              <span class="toolbar-tab__badge">{{ allAnimes.length }}</span>
            </button>
            <button
              type="button"
              class="toolbar-tab"
              :class="{ 'is-active': activeName === 'recent' }"
              @click="switchTab('recent')"
            >
              <el-icon><Clock /></el-icon>
              <span>最近播放</span>
              <span v-if="recentList.length" class="toolbar-tab__badge">{{
                recentList.length
              }}</span>
            </button>
            <button
              type="button"
              class="toolbar-tab"
              :class="{ 'is-active': activeName === 'update' }"
              @click="switchTab('update')"
            >
              <el-icon><Edit /></el-icon>
              <span>资料与密码</span>
            </button>
            <button
              type="button"
              class="toolbar-tab"
              :class="{ 'is-active': activeName === 'sources' }"
              @click="switchTab('sources')"
            >
              <el-icon><Connection /></el-icon>
              <span>数据源</span>
              <span v-if="sources.length" class="toolbar-tab__badge">{{ sources.length }}</span>
            </button>
          </nav>

          <div class="toolbar-actions">
            <el-button type="primary" class="toolbar-btn" :icon="Key" @click="switchTab('update')">
              {{ hasPassword ? '编辑资料' : '设置用户名与密码' }}
            </el-button>
            <el-button class="toolbar-btn" :icon="Switch" @click="loginStore.requestLogin()">
              切换账号
            </el-button>
            <el-button
              class="toolbar-btn toolbar-btn--danger"
              :icon="SwitchButton"
              title="退出当前账号"
              @click="logoutClick"
            >
              退出
            </el-button>
          </div>
        </div>

        <!-- ── 3. 游客安全提醒条（可收起） ──────────────────────── -->
        <div v-if="!hasPassword && !guestBannerDismissed" class="guest-banner">
          <div class="guest-banner__body">
            <el-icon class="guest-banner__icon"><WarningFilled /></el-icon>
            <span>当前为游客账号，设置密码后可防止记录丢失。</span>
          </div>
          <div class="guest-banner__ops">
            <button type="button" class="guest-banner__cta" @click="switchTab('update')">
              去绑定凭证 →
            </button>
            <button
              type="button"
              class="guest-banner__close"
              aria-label="关闭提醒"
              @click="guestBannerDismissed = true"
            >
              <el-icon><Close /></el-icon>
            </button>
          </div>
        </div>

        <!-- ── 4. 主内容舞台：四大分区 ─────────────────────────── -->
        <section v-if="activeName === 'collection'" class="stage-section">
          <div class="stage-filterbar">
            <div class="filter-pills">
              <button
                v-for="pill in COLLECTION_FILTERS"
                :key="pill.key"
                type="button"
                class="filter-pill"
                :class="{ 'is-active': collectFilter === pill.key }"
                @click="collectFilter = pill.key"
              >
                {{ pill.label }} ({{ pill.count }})
              </button>
            </div>

            <div class="stage-filterbar__right">
              <el-input
                v-model="collectKeyword"
                clearable
                size="default"
                class="collect-search"
                placeholder="快速过滤追番名称..."
                :prefix-icon="Search"
              />
              <el-select v-model="collectSort" size="default" class="collect-sort">
                <el-option label="最近更新" value="updated" />
                <el-option label="观看进度" value="progress" />
              </el-select>
            </div>
          </div>

          <div
            v-if="collectionLoading || filteredAnimes.length > 0"
            v-loading="collectionLoading"
            class="showcase-grid"
          >
            <article
              v-for="item in filteredAnimes"
              :key="item.id"
              class="anime-card"
              @click="goDetail(item.bangumi_id)"
            >
              <div class="anime-card__poster-wrap">
                <img
                  class="anime-card__poster"
                  :src="bangumiImage(item.cover) || defaultCover"
                  :alt="item.name_cn || item.title || ''"
                  loading="lazy"
                />
                <span class="anime-card__badge" :class="`is-${item.status}`">
                  {{ userAnimeStore.labelOf(item.status) }}
                </span>
                <button
                  type="button"
                  class="anime-card__remove"
                  title="取消追番"
                  aria-label="取消追番"
                  @click.stop="onCancel(item.bangumi_id)"
                >
                  <el-icon><Delete /></el-icon>
                </button>
                <div class="anime-card__poster-grad" />
                <span class="anime-card__ep-float">
                  {{
                    item.watched_episode > 0
                      ? progressShortText(item)
                      : item.total_episodes > 0
                      ? `共 ${item.total_episodes} 话`
                      : '尚未开看'
                  }}
                </span>
              </div>

              <div class="anime-card__body">
                <h3 class="anime-card__title" :title="displayAnimeTitle(item)">
                  {{ displayAnimeTitle(item) }}
                </h3>
                <div class="anime-card__progress-row">
                  <span class="anime-card__progress-text">{{ progressText(item) }}</span>
                  <span v-if="progressPercent(item) > 0" class="anime-card__pct">
                    {{ progressPercent(item) }}%
                  </span>
                </div>
                <div class="anime-card__bar">
                  <div
                    class="anime-card__bar-fill"
                    :style="{ width: `${progressPercent(item)}%` }"
                  />
                </div>
                <div class="anime-card__actions">
                  <el-button
                    type="primary"
                    size="small"
                    class="anime-card__btn-main"
                    :disabled="watchRoomLoading"
                    @click.stop="onWatchCollection(item)"
                  >
                    <el-icon><VideoPlay /></el-icon>
                    <span>{{ item.watched_episode > 0 ? '继续看' : '一起看' }}</span>
                  </el-button>
                  <el-button
                    size="small"
                    class="anime-card__btn-sub"
                    @click.stop="goDetail(item.bangumi_id)"
                  >
                    详情
                  </el-button>
                </div>
              </div>
            </article>
          </div>

          <div v-if="!collectionLoading && filteredAnimes.length === 0" class="stage-empty">
            <img :src="defaultCover" alt="" class="stage-empty__img" />
            <p class="stage-empty__title">
              {{ collectKeyword.trim() ? '没有找到匹配的追番' : '这里还没有追番记录' }}
            </p>
            <p class="stage-empty__desc">
              {{
                collectKeyword.trim()
                  ? '换个关键词试试，或切回「全部」查看收藏'
                  : '去首页或搜索页发现喜欢的番剧，点「想看」就会收进这里'
              }}
            </p>
            <el-button
              v-if="collectKeyword.trim()"
              type="primary"
              plain
              @click="collectKeyword = ''"
            >
              清空过滤
            </el-button>
            <el-button v-else type="primary" @click="router.push('/search')">去搜索番剧</el-button>
          </div>
        </section>

        <section v-else-if="activeName === 'recent'" class="stage-section">
          <div class="section-head">
            <div>
              <h2 class="section-head__title">最近播放</h2>
              <p class="section-head__sub">自动保留近 30 天本机观影足迹（最多 20 条）</p>
            </div>
            <el-button plain size="small" @click="onRefreshRecentClick">刷新记录</el-button>
          </div>

          <div v-if="recentList.length" class="showcase-grid showcase-grid--recent">
            <article
              v-for="item in recentList"
              :key="item.bangumiId"
              class="anime-card"
              @click="goDetail(item.bangumiId)"
            >
              <div class="anime-card__poster-wrap">
                <img
                  class="anime-card__poster"
                  :src="bangumiImage(item.cover) || defaultCover"
                  :alt="item.title"
                  loading="lazy"
                />
                <span class="anime-card__badge is-watching">
                  {{ formatRelativeTime(item.time) }}
                </span>
                <div class="anime-card__poster-grad" />
                <span class="anime-card__ep-float">{{ formatHistoryEpisode(item) }}</span>
              </div>
              <div class="anime-card__body">
                <h3 class="anime-card__title" :title="item.title">{{ item.title }}</h3>
                <div class="anime-card__progress-row">
                  <span class="anime-card__progress-text">
                    {{ formatStamp(item.time).slice(0, 16) }}
                  </span>
                </div>
                <div class="anime-card__actions">
                  <el-button
                    type="primary"
                    size="small"
                    class="anime-card__btn-main"
                    :disabled="watchRoomLoading"
                    @click.stop="onResumeHistory(item)"
                  >
                    <el-icon><VideoPlay /></el-icon>
                    <span>继续放映</span>
                  </el-button>
                  <el-button
                    size="small"
                    class="anime-card__btn-sub"
                    @click.stop="goDetail(item.bangumiId)"
                  >
                    详情
                  </el-button>
                </div>
              </div>
            </article>
          </div>

          <div v-else class="stage-empty">
            <img :src="defaultCover" alt="" class="stage-empty__img" />
            <p class="stage-empty__title">近 30 天暂无观看记录</p>
            <p class="stage-empty__desc">在放映室或番剧详情开始观看后，这里会自动记录上次进度</p>
            <el-button type="primary" @click="router.push('/home')">去首页挑番剧</el-button>
          </div>
        </section>

        <section v-else-if="activeName === 'update'" class="stage-section">
          <div class="profile-bento">
            <!-- 左栏：头像与凭证编辑 -->
            <div class="bento-card">
              <div class="bento-card__head">
                <h2 class="bento-card__title">修改资料与密码</h2>
              </div>

              <div class="avatar-upload">
                <el-avatar :size="72" :src="currentAvatar" />
                <div class="avatar-upload__actions">
                  <el-upload
                    :show-file-list="false"
                    :auto-upload="false"
                    accept="image/jpeg,image/png,image/gif,image/webp,.jpg,.jpeg,.png,.gif,.webp"
                    :disabled="uploading"
                    :on-change="onAvatarChange"
                  >
                    <el-button type="primary" :loading="uploading">选择头像</el-button>
                  </el-upload>
                  <p class="avatar-upload__tip">支持 jpg / png / gif / webp，不超过 5MB</p>
                </div>
              </div>

              <div v-if="!hasPassword" class="guest-form-tip">
                <el-icon class="guest-form-tip__icon"><Key /></el-icon>
                <span>设置用户名和密码后，可在其他设备登录并保留记录。</span>
              </div>

              <el-form
                ref="formRef"
                :model="formData"
                :rules="updateRules"
                label-width="96px"
                label-position="left"
                class="update-form"
              >
                <el-form-item label="用户名" prop="username">
                  <el-input v-model="formData.username" clearable :placeholder="USERNAME_HINT" />
                </el-form-item>
                <el-form-item label="用户昵称" prop="nickname">
                  <el-input v-model="formData.nickname" clearable :placeholder="NICKNAME_HINT" />
                </el-form-item>
                <el-form-item :label="hasPassword ? '新密码' : '设置密码'" prop="password">
                  <el-input
                    v-model="formData.password"
                    type="password"
                    show-password
                    clearable
                    :placeholder="passwordPlaceholder"
                  />
                </el-form-item>
                <div class="update-form__footer">
                  <el-button type="primary" :loading="updating" @click="updateClick">
                    保存修改
                  </el-button>
                  <el-button @click="syncUpdateForm">还原</el-button>
                </div>
              </el-form>
            </div>

            <!-- 右栏：账号档案与安全概览 -->
            <aside class="bento-card bento-card--side">
              <div class="bento-card__head">
                <h2 class="bento-card__title">账号档案概览</h2>
                <span
                  class="security-tag"
                  :class="hasPassword ? 'security-tag--ok' : 'security-tag--warn'"
                >
                  {{ hasPassword ? '凭证已保护' : '游客临时态' }}
                </span>
              </div>

              <dl class="dossier-list">
                <div class="dossier-list__row">
                  <dt>用户 ID</dt>
                  <dd class="mono">{{ userInfo?.user_id }}</dd>
                </div>
                <div class="dossier-list__row">
                  <dt>登录用户名</dt>
                  <dd>@{{ userInfo?.username }}</dd>
                </div>
                <div class="dossier-list__row">
                  <dt>展示昵称</dt>
                  <dd>{{ userInfo?.nickname }}</dd>
                </div>
                <div class="dossier-list__row">
                  <dt>密码状态</dt>
                  <dd>{{ hasPassword ? '已设置密码' : '尚未设置密码' }}</dd>
                </div>
                <div class="dossier-list__row">
                  <dt>创建时间</dt>
                  <dd>{{ joinDateText || '-' }}</dd>
                </div>
                <div class="dossier-list__row">
                  <dt>当前权限</dt>
                  <dd>{{ roleLabel }}</dd>
                </div>
              </dl>

              <div class="dossier-actions">
                <el-button class="toolbar-btn" :icon="Switch" @click="loginStore.requestLogin()">
                  切换已有账号
                </el-button>
                <el-button
                  class="toolbar-btn toolbar-btn--danger"
                  :icon="SwitchButton"
                  @click="logoutClick"
                >
                  退出当前账号
                </el-button>
              </div>
            </aside>
          </div>
        </section>

        <section v-else-if="activeName === 'sources'" class="stage-section">
          <div class="source-add">
            <el-input
              v-model="sourceUrl"
              clearable
              placeholder="订阅 URL"
              @keyup.enter="onAddSource"
            />
            <el-input
              v-model="sourceName"
              clearable
              class="source-add__name"
              placeholder="名称"
              @keyup.enter="onAddSource"
            />
            <el-button type="primary" :loading="sourceSaving" @click="onAddSource">添加</el-button>
          </div>

          <div class="source-section-head">
            <span>订阅</span>
          </div>
          <div v-loading="sourceLoading" class="source-list">
            <div
              v-for="(s, index) in sources"
              :key="s.id"
              class="source-row"
              draggable="true"
              @dragstart="onSubDragStart(index)"
              @dragover.prevent
              @drop="onSubDrop(index)"
            >
              <span class="source-row__handle" title="拖动排序">⋮⋮</span>
              <el-avatar :size="40" :src="sourceIcon(s)" class="source-row__avatar">
                {{ (s.name || '源').slice(0, 1) }}
              </el-avatar>
              <div class="source-row__main">
                <div class="source-row__title">
                  <span class="source-row__kind">{{ kindLabel(s.kind) }}</span>
                  <span class="source-row__name">{{ s.name }}</span>
                </div>
                <div class="source-row__url" :title="s.url">{{ s.url }}</div>
              </div>
              <div class="source-row__actions">
                <el-switch
                  :model-value="!!s.enabled"
                  size="small"
                  @change="(v: string | number | boolean) => onToggleSource(s.id, !!v)"
                />
                <el-button link type="primary" @click="openEditSource(s)">编辑</el-button>
                <el-button link type="danger" @click="onRemoveSource(s.id)">删除</el-button>
              </div>
            </div>
            <el-empty v-if="!sourceLoading && sources.length === 0" description="暂无订阅" />
          </div>

          <div class="source-catalog">
            <div class="source-section-head">
              <span>站点</span>
              <el-button link type="primary" :loading="catalogLoading" @click="loadCatalog(true)">
                刷新
              </el-button>
            </div>
            <div v-loading="catalogLoading" class="source-list">
              <div
                v-for="(e, index) in catalogView"
                :key="e.key"
                class="source-row source-row--child"
                :class="{ 'source-row--off': !isSiteEnabled(e.key) }"
                draggable="true"
                @dragstart="onSiteDragStart(index)"
                @dragover.prevent
                @drop="onSiteDrop(index)"
              >
                <span class="source-row__handle" title="拖动排序">⋮⋮</span>
                <el-avatar :size="36" :src="e.iconUrl || undefined" class="source-row__avatar">
                  {{ (e.name || '?').slice(0, 1) }}
                </el-avatar>
                <div class="source-row__main">
                  <div class="source-row__title">
                    <span class="source-row__kind">{{ e.factoryId === 'rss' ? 'BT' : '流' }}</span>
                    <span class="source-row__name">{{ displaySiteName(e) }}</span>
                  </div>
                  <div class="source-row__url" :title="e.searchUrl || e.subscriptionUrl">
                    {{ e.searchUrl || e.subscriptionUrl }}
                  </div>
                </div>
                <div class="source-row__actions">
                  <el-switch
                    :model-value="isSiteEnabled(e.key)"
                    size="small"
                    @change="(v: string | number | boolean) => onToggleSite(e.key, !!v)"
                  />
                  <el-button link type="primary" @click="openEditSite(e)">编辑</el-button>
                  <el-button link type="danger" @click="onRemoveSite(e.key)">删除</el-button>
                </div>
              </div>
              <el-empty v-if="!catalogLoading && catalogView.length === 0" description="暂无站点" />
            </div>
          </div>

          <el-dialog
            v-model="editVisible"
            title="编辑订阅"
            width="480px"
            destroy-on-close
            @closed="resetEdit"
          >
            <el-form label-position="top">
              <el-form-item label="名称">
                <el-input v-model="editForm.name" maxlength="128" show-word-limit />
              </el-form-item>
              <el-form-item label="地址">
                <el-input v-model="editForm.url" type="textarea" :rows="2" />
              </el-form-item>
              <el-form-item label="启用">
                <el-switch v-model="editForm.enabled" />
              </el-form-item>
            </el-form>
            <template #footer>
              <el-button @click="editVisible = false">取消</el-button>
              <el-button type="primary" :loading="editSaving" @click="onSaveEdit">保存</el-button>
            </template>
          </el-dialog>

          <el-dialog
            v-model="siteEditVisible"
            title="编辑站点"
            width="400px"
            destroy-on-close
            @closed="resetSiteEdit"
          >
            <el-form label-position="top">
              <el-form-item label="名称">
                <el-input v-model="siteEditForm.name" maxlength="128" />
              </el-form-item>
            </el-form>
            <template #footer>
              <el-button @click="siteEditVisible = false">取消</el-button>
              <el-button type="primary" @click="onSaveSiteEdit">保存</el-button>
            </template>
          </el-dialog>
        </section>

        <!-- 头像裁剪弹窗放在容器根层：Hero 点头像与修改资料区复用同一份逻辑 -->
        <AvatarCropDialog
          v-model="cropVisible"
          :image-url="cropImageUrl"
          @confirm="onCropConfirm"
          @closed="revokeCropUrl"
        />
      </div>
    </template>
    <template v-else>
      <AuthGate
        title="登录后查看个人中心"
        desc="管理个人资料、同步我的追番记录与自定义数据源配置。"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import { notify } from '@/utils/notify'
import { useLoginStore } from '@/stores/modules/login'
import { useUserAnimeStore } from '@/stores/modules/userAnime'
import { useWatchRoom } from '@/composables/useWatchRoom'
import { track } from '@/utils/track'
import { updateUserStatus } from '@/api/login'
import {
  addMediaSource,
  listMediaSourceCatalog,
  listMediaSources,
  removeMediaSource,
  reorderMediaSources,
  updateMediaSource,
  type MediaCatalogEntry,
  type MediaSourceItem,
} from '@/api/media-source'
import {
  applyCatalogPrefs,
  clearCatalogCache,
  isCatalogEnabled,
  loadCatalogCache,
  loadCatalogPrefs,
  saveCatalogCache,
  saveCatalogPrefs,
  type CatalogPrefs,
} from '@/utils/media-catalog-cache'
import type { IUserAnime, UserAnimeStatus } from '@/api/types'
import type { FormInstance, FormRules, UploadFile } from 'element-plus'
import {
  Camera,
  Clock,
  Close,
  Connection,
  Delete,
  Edit,
  Key,
  Search,
  Star,
  Switch,
  SwitchButton,
  VideoPlay,
  WarningFilled,
} from '@element-plus/icons-vue'
import AuthGate from '@/components/AuthGate/AuthGate.vue'
import AvatarCropDialog from '@/components/AvatarCrop/AvatarCropDialog.vue'
import { formatStamp, formatUtcString } from '@/utils/date-format'
import { PASSWORD_HINT, passwordRule } from '@/utils/password'
import { NICKNAME_HINT, nicknameRule, normalizeNickname } from '@/utils/nickname'
import { USERNAME_HINT, normalizeUsername, usernameRule } from '@/utils/username'
import { getPlayHistory, syncPlayHistory, type PlayHistoryItem } from '@/utils/play-history'
import { appConfirm } from '@/composables/useConfirm'
import { resolveAvatarUrl } from '@/utils/avatar'
import { bangumiImage } from '@/utils/bangumi-image'
import empty from '@/assets/images/empty.png'
import userHeroBanner from '@/assets/images/user-hero-banner.jpg'

type TabKey = 'collection' | 'recent' | 'update' | 'sources'
type CollectionFilterKey = 'all' | UserAnimeStatus

const TAB_NAMES: TabKey[] = ['collection', 'recent', 'update', 'sources']

const activeName = ref<TabKey>('collection')
const collectFilter = ref<CollectionFilterKey>('all')
const collectKeyword = ref('')
const collectSort = ref<'updated' | 'progress'>('updated')
const guestBannerDismissed = ref(false)
const defaultCover = empty
const MAX_AVATAR_SIZE = 5 * 1024 * 1024

const loginStore = useLoginStore()
const userAnimeStore = useUserAnimeStore()
const router = useRouter()
const route = useRoute()

const isLogin = computed(() => loginStore.token !== '')
const userInfo = computed(() => loginStore.userInfo)
const hasPassword = computed(() => loginStore.hasPassword)
const currentAvatar = computed(() => resolveAvatarUrl(userInfo.value?.avatar))
const joinDateText = computed(() =>
  userInfo.value?.create_time ? formatUtcString(userInfo.value.create_time, 'YYYY-MM-DD') : '',
)
const roleLabel = computed(() => (userInfo.value?.role === 'root' ? '管理员' : '普通用户'))

const uploading = ref(false)
const updating = ref(false)
const cropVisible = ref(false)
const cropImageUrl = ref('')
const collectionLoading = ref(false)
const recentList = ref<PlayHistoryItem[]>(getPlayHistory())

const latestPlay = computed(() => recentList.value[0] || null)

const allAnimes = computed(() => Object.values(userAnimeStore.itemsById))

const countByStatus = computed(() => {
  const counts = { watching: 0, wish: 0, done: 0 }
  for (const item of allAnimes.value) {
    if (item.status === 'watching') counts.watching += 1
    else if (item.status === 'wish') counts.wish += 1
    else if (item.status === 'done') counts.done += 1
  }
  return counts
})

const COLLECTION_FILTERS = computed(() => [
  { key: 'all' as const, label: '全部', count: allAnimes.value.length },
  { key: 'watching' as const, label: '在看', count: countByStatus.value.watching },
  { key: 'wish' as const, label: '想看', count: countByStatus.value.wish },
  { key: 'done' as const, label: '看完', count: countByStatus.value.done },
])

const filteredAnimes = computed(() => {
  const kw = collectKeyword.value.trim().toLowerCase()
  const rows = allAnimes.value.filter((item) => {
    if (collectFilter.value !== 'all' && item.status !== collectFilter.value) return false
    if (!kw) return true
    const text = `${item.name_cn || ''} ${item.title || ''} ${item.bangumi_id}`.toLowerCase()
    return text.includes(kw)
  })
  return rows.sort((a, b) => {
    if (collectSort.value === 'progress') {
      const diff = progressPercent(b) - progressPercent(a)
      if (diff !== 0) return diff
    }
    return new Date(b.update_time).getTime() - new Date(a.update_time).getTime()
  })
})

const passwordPlaceholder = computed(() =>
  hasPassword.value
    ? `留空不修改密码（${PASSWORD_HINT}）`
    : `设置密码后支持跨设备登录（${PASSWORD_HINT}）`,
)

function revokeCropUrl() {
  if (!cropImageUrl.value) return
  URL.revokeObjectURL(cropImageUrl.value)
  cropImageUrl.value = ''
}

function switchTab(tab: TabKey) {
  activeName.value = tab
}

function jumpCollectionFilter(status: UserAnimeStatus) {
  collectFilter.value = status
  activeName.value = 'collection'
}

function refreshRecent(forceSync = false) {
  const uid = loginStore.userInfo?.user_id
  recentList.value = getPlayHistory(uid)
  if (isLogin.value && uid) {
    void syncPlayHistory(forceSync, uid).then((rows) => {
      recentList.value = rows
    })
  }
}

function onRefreshRecentClick() {
  refreshRecent(true)
}

function formatRelativeTime(ts: number): string {
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60_000))
  if (diffMin < 1) return '刚刚'
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return `${diffHour} 小时前`
  const diffDay = Math.floor(diffHour / 24)
  if (diffDay < 30) return `${diffDay} 天前`
  return formatStamp(ts).slice(0, 10)
}

function formatHistoryEpisode(item: PlayHistoryItem): string {
  if (item.episodeName) return item.episodeName
  if (item.episodeSort != null) return `第 ${item.episodeSort} 话`
  return '继续观看'
}

function displayAnimeTitle(item: IUserAnime): string {
  return item.name_cn || item.title || `番剧 #${item.bangumi_id}`
}

function progressShortText(item: IUserAnime): string {
  if (item.total_episodes > 0) return `${item.watched_episode} / ${item.total_episodes} 话`
  return `看到第 ${item.watched_episode} 话`
}

function progressPercent(item: IUserAnime): number {
  if (item.status === 'done') return 100
  if (item.watched_episode <= 0) return 0
  if (item.total_episodes > 0) {
    return Math.min(100, Math.round((item.watched_episode / item.total_episodes) * 100))
  }
  return 35
}

const formData = ref({
  username: loginStore.userInfo?.username || '',
  nickname: loginStore.userInfo?.nickname || '',
  password: '',
})
const formRef = ref<FormInstance>()

const updateRules: FormRules = {
  username: [{ required: true, message: '用户名不能为空', trigger: 'blur' }, usernameRule(false)],
  nickname: [{ required: true, message: '昵称不能为空', trigger: 'blur' }, nicknameRule()],
  password: [passwordRule(true)],
}

function syncUpdateForm() {
  formData.value = {
    username: userInfo.value?.username || '',
    nickname: userInfo.value?.nickname || '',
    password: '',
  }
  void nextTick(() => formRef.value?.clearValidate())
}

const logoutClick = async () => {
  if (!loginStore.userInfo) return
  const ok = await appConfirm({
    title: '退出登录',
    message: hasPassword.value
      ? '退出后将自动分配新的随机游客账号继续浏览，确定继续吗？'
      : '当前为未设置密码的游客账号，退出后将自动分配新游客账号且无法再登回当前账号，确定继续吗？',
    confirmText: '确认退出',
    type: 'danger',
  })
  if (!ok) return

  updateUserStatus(loginStore.userInfo.user_id, 0).catch(() => undefined)
  await loginStore.logoutAction(true)
  guestBannerDismissed.value = false
  syncUpdateForm()
  notify({
    type: 'success',
    title: '已退出并切换为新游客账号',
  })
}

const updateClick = () => {
  formRef.value?.validate(async (valid) => {
    if (!valid || updating.value || !loginStore.userInfo) return

    const nextUsername = normalizeUsername(formData.value.username)
    const nextNickname = normalizeNickname(formData.value.nickname)
    const nextPassword = formData.value.password

    const payload: { username?: string; nickname?: string; password?: string } = {}
    const changedLabels: string[] = []
    if (nextUsername && nextUsername !== loginStore.userInfo.username) {
      payload.username = nextUsername
      changedLabels.push('用户名')
    }
    if (nextNickname && nextNickname !== loginStore.userInfo.nickname) {
      payload.nickname = nextNickname
      changedLabels.push('昵称')
    }
    if (nextPassword) {
      payload.password = nextPassword
      changedLabels.push('密码')
    }

    if (changedLabels.length === 0) {
      notify({
        type: 'info',
        title: '未做任何修改',
      })
      return
    }

    const ok = await appConfirm({
      title: '确认修改',
      message: `将更新${changedLabels.join('、')}，确定继续吗？`,
      confirmText: '确认修改',
    })
    if (!ok) return

    updating.value = true
    try {
      await loginStore.updateUserAction(loginStore.userInfo.user_id, payload)
      notify({
        type: 'success',
        title: '更新成功',
      })
      formData.value.password = ''
      // 改密会吊销该用户全部 refreshToken（含本机）；用最新用户名与新密码静默重登
      if (payload.password) {
        try {
          await loginStore.loginAction({
            username: loginStore.userInfo!.username,
            password: payload.password,
          })
        } catch {
          notify({
            type: 'warning',
            title: '请重新登录',
            message: '密码已更新，请使用新密码重新登录',
          })
        }
      }
      syncUpdateForm()
    } catch {
      // 拦截器已提示
    } finally {
      updating.value = false
    }
  })
}

async function onAvatarChange(uploadFile: UploadFile) {
  const raw = uploadFile.raw
  if (!raw) return

  if (raw.size > MAX_AVATAR_SIZE) {
    notify({ type: 'error', title: '图片不能超过 5MB' })
    return
  }

  const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']
  if (raw.type && !allowed.includes(raw.type)) {
    notify({ type: 'error', title: '仅支持 jpg / png / gif / webp' })
    return
  }

  revokeCropUrl()
  cropImageUrl.value = URL.createObjectURL(raw)
  cropVisible.value = true
}

async function onCropConfirm(file: File) {
  uploading.value = true
  try {
    await loginStore.uploadAvatarAction(file)
    notify({ type: 'success', title: '头像上传成功' })
  } catch {
    /* 拦截器已提示 */
  } finally {
    uploading.value = false
    revokeCropUrl()
  }
}

async function loadAllCollection(force = false) {
  if (!isLogin.value) return
  collectionLoading.value = true
  try {
    await userAnimeStore.ensureStatusIndex(force)
  } finally {
    collectionLoading.value = false
  }
}

// ── 数据源逻辑（完整保留原有能力） ────────────────────────────
const sources = ref<MediaSourceItem[]>([])
const sourceLoading = ref(false)
const sourceSaving = ref(false)
const sourceUrl = ref('')
const sourceName = ref('')
const catalogRaw = ref<MediaCatalogEntry[]>([])
const catalogPrefs = ref<CatalogPrefs>(loadCatalogPrefs())
const catalogLoading = ref(false)
const editVisible = ref(false)
const editSaving = ref(false)
const editId = ref('')
const editForm = ref({ name: '', url: '', enabled: true })
const siteEditVisible = ref(false)
const siteEditKey = ref('')
const siteEditForm = ref({ name: '' })
let subDragFrom = -1
let siteDragFrom = -1

const catalogView = computed(() => applyCatalogPrefs(catalogRaw.value, catalogPrefs.value))

const defaultSourceIcon =
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect fill="#2f3042" width="40" height="40" rx="8"/><text x="50%" y="54%" fill="#68c6bd" font-size="16" text-anchor="middle" dominant-baseline="middle">源</text></svg>`,
  )

async function loadSources() {
  if (!isLogin.value) return
  sourceLoading.value = true
  try {
    sources.value = (await listMediaSources()) || []
  } catch {
    sources.value = []
  } finally {
    sourceLoading.value = false
  }
}

function kindLabel(kind: string) {
  if (kind === 'rss') return 'BT'
  if (kind === 'web') return '流'
  return '混合'
}

function sourceIcon(s: MediaSourceItem) {
  if (s.kind === 'rss') return 'https://nyaa.land/static/favicon.png'
  if (s.url.includes('css1')) {
    return 'https://enlienli.link/upload/mxprocms/20230707-1/49f4b8a7fd5cbf77ffcfa7a52e755675.gif'
  }
  return defaultSourceIcon
}

function persistPrefs() {
  saveCatalogPrefs(catalogPrefs.value)
}

function isSiteEnabled(key: string) {
  return isCatalogEnabled(key, catalogPrefs.value)
}

function displaySiteName(e: MediaCatalogEntry) {
  return catalogPrefs.value.names[e.key] || e.name
}

async function loadCatalog(force = false) {
  const userId = loginStore.userInfo?.user_id || ''
  catalogLoading.value = true
  try {
    if (!force) {
      const cached = loadCatalogCache(userId)
      if (cached?.length) {
        catalogRaw.value = cached
        catalogPrefs.value = loadCatalogPrefs()
        return
      }
    }
    const res = await listMediaSourceCatalog()
    const entries = res?.entries || []
    const errors = res?.errors || []
    if (entries.length) {
      catalogRaw.value = entries
      if (!errors.length) saveCatalogCache(entries, userId)
    }
    catalogPrefs.value = loadCatalogPrefs()
    await loadSources()
    if (errors.length) {
      notify({
        type: 'warning',
        title: '部分订阅拉取失败',
        message: errors.join('；'),
      })
    }
  } catch {
    if (!catalogRaw.value.length) catalogRaw.value = []
  } finally {
    catalogLoading.value = false
  }
}

async function onAddSource() {
  const url = sourceUrl.value.trim()
  if (!url) return
  sourceSaving.value = true
  try {
    await addMediaSource({
      url,
      name: sourceName.value.trim() || undefined,
    })
    sourceUrl.value = ''
    sourceName.value = ''
    clearCatalogCache()
    await loadSources()
    await loadCatalog(true)
  } catch {
    /* 拦截器已提示 */
  } finally {
    sourceSaving.value = false
  }
}

async function onToggleSource(id: string, enabled: boolean) {
  try {
    await updateMediaSource(id, { enabled })
    clearCatalogCache()
    await loadSources()
    await loadCatalog(true)
  } catch {
    /* 拦截器已提示 */
  }
}

async function onRemoveSource(id: string) {
  const ok = await appConfirm({
    title: '删除数据源',
    message: '删除后该订阅将不再参与搜源，确定删除吗？',
    confirmText: '删除',
    type: 'danger',
  })
  if (!ok) return
  try {
    await removeMediaSource(id)
    clearCatalogCache()
    await loadSources()
    await loadCatalog(true)
  } catch {
    /* 拦截器已提示 */
  }
}

function openEditSource(s: MediaSourceItem) {
  editId.value = s.id
  editForm.value = { name: s.name, url: s.url, enabled: !!s.enabled }
  editVisible.value = true
}

function resetEdit() {
  editId.value = ''
  editForm.value = { name: '', url: '', enabled: true }
}

async function onSaveEdit() {
  if (!editId.value) return
  editSaving.value = true
  try {
    await updateMediaSource(editId.value, {
      name: editForm.value.name.trim(),
      url: editForm.value.url.trim(),
      enabled: editForm.value.enabled,
    })
    editVisible.value = false
    clearCatalogCache()
    await loadSources()
    await loadCatalog(true)
  } catch {
    /* 拦截器已提示 */
  } finally {
    editSaving.value = false
  }
}

function onSubDragStart(index: number) {
  subDragFrom = index
}

async function onSubDrop(to: number) {
  const from = subDragFrom
  subDragFrom = -1
  if (from < 0 || from === to) return
  const list = [...sources.value]
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  sources.value = list
  try {
    await reorderMediaSources(list.map((s) => s.id))
    clearCatalogCache()
    await loadCatalog(true)
  } catch {
    await loadSources()
  }
}

function onToggleSite(key: string, enabled: boolean) {
  catalogPrefs.value = {
    ...catalogPrefs.value,
    enabled: { ...catalogPrefs.value.enabled, [key]: enabled },
  }
  persistPrefs()
}

function openEditSite(e: MediaCatalogEntry) {
  siteEditKey.value = e.key
  siteEditForm.value = { name: displaySiteName(e) }
  siteEditVisible.value = true
}

function resetSiteEdit() {
  siteEditKey.value = ''
  siteEditForm.value = { name: '' }
}

function onSaveSiteEdit() {
  const key = siteEditKey.value
  const name = siteEditForm.value.name.trim()
  if (!key || !name) return
  catalogPrefs.value = {
    ...catalogPrefs.value,
    names: { ...catalogPrefs.value.names, [key]: name },
  }
  persistPrefs()
  siteEditVisible.value = false
}

function onRemoveSite(key: string) {
  const order = catalogPrefs.value.order.filter((k) => k !== key)
  const enabled = { ...catalogPrefs.value.enabled, [key]: false }
  catalogPrefs.value = { ...catalogPrefs.value, order, enabled }
  persistPrefs()
}

function onSiteDragStart(index: number) {
  siteDragFrom = index
}

function onSiteDrop(to: number) {
  const from = siteDragFrom
  siteDragFrom = -1
  if (from < 0 || from === to) return
  const list = [...catalogView.value]
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  catalogPrefs.value = {
    ...catalogPrefs.value,
    order: list.map((e) => e.key),
  }
  persistPrefs()
}

// ── 分区数据加载 & URL 同步 ───────────────────────────────────
function ensureTabData(name: TabKey) {
  if (!isLogin.value) return
  if (name === 'collection') {
    void loadAllCollection(false)
  } else if (name === 'recent') {
    refreshRecent(true)
  } else if (name === 'sources') {
    void loadSources().then(() => loadCatalog(false))
  } else if (name === 'update') {
    syncUpdateForm()
  }
}

function normalizeTab(raw: string): TabKey | null {
  if (raw === 'userinfo') return 'collection'
  if ((TAB_NAMES as string[]).includes(raw)) return raw as TabKey
  return null
}

function applyTabFromQuery(): boolean {
  const tab = normalizeTab(String(route.query.tab || ''))
  if (tab && tab !== activeName.value) {
    activeName.value = tab
    return true
  }
  return false
}

watch(activeName, (name) => {
  ensureTabData(name)
  if (String(route.query.tab || '') !== name) {
    void router.replace({ path: '/user', query: { tab: name } })
  }
})

watch(() => route.query.tab, applyTabFromQuery)

watch(
  () => loginStore.userInfo?.user_id,
  (uid, prevUid) => {
    if (!uid || uid === prevUid) return
    guestBannerDismissed.value = false
    syncUpdateForm()
    refreshRecent(true)
    catalogRaw.value = []
    sources.value = []
    void loadAllCollection(true)
    void loadSources()
    if (activeName.value === 'sources') {
      void loadCatalog(false)
    }
  },
)

onMounted(() => {
  if (!applyTabFromQuery()) {
    ensureTabData(activeName.value)
  }
  if (isLogin.value) {
    // 预拉追番全量索引、最近播放与订阅数，让头图统计与工具栏徽章立即可见
    refreshRecent(false)
    void loadAllCollection(false)
    void loadSources()
  }
})

// ── 追番文案与放映室操作 ─────────────────────────────────────
function progressText(item: IUserAnime): string {
  if (item.watched_episode <= 0) {
    return item.total_episodes > 0 ? `未看 · 共 ${item.total_episodes} 话` : '尚未开始观看'
  }
  return item.total_episodes > 0
    ? `看到第 ${item.watched_episode} 话 / 共 ${item.total_episodes} 话`
    : `看到第 ${item.watched_episode} 话`
}

const { roomLoading: watchRoomLoading, enterOrCreateRoom } = useWatchRoom()

function goDetail(id: number) {
  router.push(`/detail/${id}`)
}

async function onWatchCollection(item: IUserAnime) {
  const title = displayAnimeTitle(item)
  const res = await enterOrCreateRoom({
    animeId: item.bangumi_id,
    title,
    cover: item.cover,
    episodeSort: item.watched_episode > 0 ? item.watched_episode : undefined,
  })
  if (res) {
    track('user.anime.watch', {
      id: item.bangumi_id,
      status: item.status,
      mode: res.mode,
    })
  }
}

async function onResumeHistory(item: PlayHistoryItem) {
  const res = await enterOrCreateRoom({
    animeId: item.bangumiId,
    title: item.title,
    cover: item.cover,
    episodeSort: item.episodeSort ?? undefined,
  })
  if (res) {
    track('user.history.watch', {
      id: item.bangumiId,
      mode: res.mode,
    })
  }
}

async function onCancel(bangumiId: number) {
  const ok = await appConfirm({
    title: '取消追番',
    message: '确定从追番列表中移除这部作品吗？',
    confirmText: '取消追番',
    type: 'danger',
  })
  if (!ok) return
  await userAnimeStore.cancel(bangumiId)
  notify({ type: 'success', title: '已取消追番' })
}
</script>

<style scoped lang="less">
@import '~styles/page';

.user-shell {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-top: 2px;
}

/* ── 1. 暮夜全景影院头图 Hero ─────────────────────────────── */
.user-hero {
  position: relative;
  min-height: 204px;
  border-radius: 20px;
  overflow: hidden;
  border: 1px solid rgba(104, 198, 189, 0.2);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
  display: flex;
  align-items: flex-end;

  &__bg {
    position: absolute;
    inset: 0;
    background-image: var(--hero-bg);
    background-size: cover;
    background-position: center 35%;
    filter: saturate(1.06);
  }

  &__scrim {
    position: absolute;
    inset: 0;
    background: linear-gradient(
      115deg,
      rgba(19, 18, 31, 0.84) 0%,
      rgba(26, 25, 42, 0.72) 55%,
      rgba(20, 21, 34, 0.9) 100%
    );
  }

  &__content {
    position: relative;
    z-index: 1;
    width: 100%;
    padding: 44px 26px 22px;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 20px;
    flex-wrap: wrap;
    box-sizing: border-box;
    color: #fff;
  }

  &__identity {
    display: flex;
    align-items: center;
    gap: 18px;
    min-width: 0;
    flex: 1 1 380px;
  }

  &__info {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  &__title-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  &__name {
    margin: 0;
    font-size: 24px;
    font-weight: 700;
    line-height: 1.25;
    color: #fff;
    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    word-break: break-word;
  }

  &__meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 13px;
    color: rgba(255, 255, 255, 0.76);
  }

  &__stats {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    margin-top: 2px;
  }
}

.meta-dot {
  opacity: 0.45;
}

.role-pill {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #8ee6dd;
  background: rgba(104, 198, 189, 0.16);
  border: 1px solid rgba(104, 198, 189, 0.35);
  white-space: nowrap;

  &--root {
    color: #ffd37a;
    background: rgba(230, 162, 60, 0.2);
    border-color: rgba(230, 162, 60, 0.45);
  }
}

.guest-pill {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #ffc2c2;
  background: rgba(224, 107, 107, 0.22);
  border: 1px solid rgba(224, 107, 107, 0.45);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.2s, transform 0.2s;

  &:hover {
    background: rgba(224, 107, 107, 0.36);
    transform: translateY(-1px);
  }
}

.stat-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 8px;
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.85);
  font-size: 13px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.2s, color 0.2s;

  strong {
    font-size: 15px;
    font-weight: 700;
    color: #fff;
  }

  &:hover {
    background: rgba(104, 198, 189, 0.24);
    color: #fff;
  }
}

.stat-sep {
  color: rgba(255, 255, 255, 0.3);
  font-size: 12px;
}

.hero-avatar-upload {
  flex-shrink: 0;
}

.hero-avatar-btn {
  position: relative;
  display: inline-flex;
  padding: 0;
  border-radius: 50%;
  border: 3px solid rgba(104, 198, 189, 0.85);
  box-shadow: 0 0 22px rgba(104, 198, 189, 0.35);
  background: #1e1d2b;
  cursor: pointer;
  transition: transform 0.2s, box-shadow 0.2s;

  &:hover {
    transform: scale(1.03);
    box-shadow: 0 0 28px rgba(104, 198, 189, 0.55);

    .hero-avatar-btn__mask {
      opacity: 1;
    }
  }

  &__img {
    display: block;
  }

  &__mask {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    background: rgba(19, 18, 31, 0.55);
    color: #fff;
    font-size: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0;
    transition: opacity 0.2s;
  }

  &__badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: #68c6bd;
    color: #1e1d2b;
    border: 2px solid #222433;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
  }
}

.hero-resume {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 14px;
  background: rgba(34, 36, 51, 0.72);
  backdrop-filter: blur(12px);
  border: 1px solid rgba(104, 198, 189, 0.28);
  max-width: 340px;
  min-width: 240px;
  flex-shrink: 0;

  &--empty {
    justify-content: space-between;
  }

  &__cover {
    width: 46px;
    height: 62px;
    border-radius: 8px;
    object-fit: cover;
    flex-shrink: 0;
    cursor: pointer;
    background: #2f3042;
  }

  &__meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
    cursor: pointer;
  }

  &__kicker {
    font-size: 11px;
    color: #8ee6dd;
    white-space: nowrap;
  }

  &__title {
    font-size: 14px;
    font-weight: 600;
    color: #fff;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__ep {
    font-size: 12px;
    color: rgba(255, 255, 255, 0.72);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__play {
    flex-shrink: 0;
    width: 38px;
    height: 38px;
    border-radius: 50%;
    border: none;
    background: #68c6bd;
    color: #1e1d2b;
    font-size: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: transform 0.2s, background-color 0.2s;

    &:hover:not(:disabled) {
      transform: scale(1.06);
      background: #86d2cb;
    }

    &:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
  }
}

/* ── 2. 全宽胶囊工具条 ─────────────────────────────────────── */
.user-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.toolbar-tabs {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.toolbar-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--el-border-color-lighter);
  background: var(--aside-bg-color);
  color: var(--font-unactive-color);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s ease;

  &:hover {
    color: var(--primary-color);
    border-color: var(--el-border-color);
  }

  &.is-active {
    background: var(--primary-color);
    border-color: var(--primary-color);
    color: var(--on-primary);

    .toolbar-tab__badge {
      background: rgba(0, 0, 0, 0.16);
      color: var(--on-primary);
    }
  }

  &__badge {
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 11px;
    background: var(--surface-weak);
    color: var(--font-unactive-color);
  }
}

.toolbar-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.toolbar-btn {
  white-space: nowrap;
  border-radius: 999px;

  &--danger {
    color: var(--warning-color);
    border-color: rgba(224, 107, 107, 0.35);

    &:hover {
      color: var(--warning-color);
      border-color: var(--warning-color);
      background: rgba(224, 107, 107, 0.12);
    }
  }
}

/* ── 3. 游客提示横幅 ───────────────────────────────────────── */
.guest-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-radius: 12px;
  background: rgba(224, 107, 107, 0.12);
  border: 1px solid rgba(224, 107, 107, 0.3);
  color: var(--font-color);
  font-size: 13px;

  &__body {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  &__icon {
    color: var(--warning-color);
    font-size: 16px;
    flex-shrink: 0;
  }

  &__ops {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-left: auto;
  }

  &__cta {
    border: none;
    background: transparent;
    color: var(--primary-color);
    font-weight: 600;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }

  &__close {
    border: none;
    background: transparent;
    color: var(--font-unactive-color);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    padding: 2px;

    &:hover {
      color: var(--font-color);
    }
  }
}

/* ── 4. 主内容舞台：追番海报展厅 ───────────────────────────── */
.stage-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.stage-filterbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  &__right {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
}

.filter-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.filter-pill {
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--el-border-color-lighter);
  background: transparent;
  color: var(--font-unactive-color);
  font-size: 13px;
  line-height: 1.4;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  // 仅过渡颜色与边框，避免 Windows 下 Microsoft YaHei 切换字重（400 → 600 伪粗体）导致小字号笔画变形和宽度抖动
  transition: background-color 0.2s, border-color 0.2s, color 0.2s;
  -webkit-font-smoothing: antialiased;

  &:hover {
    color: var(--primary-color);
    border-color: var(--el-border-color);
  }

  &.is-active {
    background: rgba(104, 198, 189, 0.16);
    border-color: var(--primary-color);
    color: var(--primary-color);
  }
}

.collect-search {
  width: 210px;
}

.collect-sort {
  width: 116px;
}

.showcase-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 16px;
  min-height: 160px;
}

.anime-card {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  overflow: hidden;
  background: var(--aside-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  cursor: pointer;
  transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease;

  &:hover {
    transform: translateY(-3px);
    border-color: var(--el-border-color);
    box-shadow: 0 10px 24px var(--shadow-color);

    .anime-card__remove {
      opacity: 1;
    }
  }

  &__poster-wrap {
    position: relative;
    aspect-ratio: 3 / 4;
    overflow: hidden;
    background: var(--surface-strong);
  }

  &__poster {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  &__poster-grad {
    position: absolute;
    inset: auto 0 0 0;
    height: 54px;
    background: linear-gradient(to top, rgba(19, 18, 31, 0.85), transparent);
    pointer-events: none;
  }

  &__badge {
    position: absolute;
    top: 10px;
    left: 10px;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    color: #fff;
    backdrop-filter: blur(6px);
    background: rgba(34, 36, 51, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.16);

    &.is-watching {
      background: rgba(26, 127, 117, 0.86);
      border-color: rgba(104, 198, 189, 0.5);
    }

    &.is-done {
      background: rgba(74, 92, 138, 0.86);
    }
  }

  &__remove {
    position: absolute;
    top: 10px;
    right: 10px;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: none;
    background: rgba(19, 18, 31, 0.72);
    color: rgba(255, 255, 255, 0.85);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.2s, background-color 0.2s, color 0.2s;

    &:hover {
      background: var(--warning-color);
      color: #fff;
    }
  }

  &__ep-float {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 8px;
    font-size: 12px;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.92);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px 14px;
  }

  &__title {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--font-color);
    min-height: 40px;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }

  &__progress-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
    color: var(--font-unactive-color);
  }

  &__progress-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__pct {
    color: var(--primary-color);
    font-weight: 600;
    flex-shrink: 0;
  }

  &__bar {
    height: 4px;
    border-radius: 999px;
    background: var(--surface-strong);
    overflow: hidden;
  }

  &__bar-fill {
    height: 100%;
    border-radius: 999px;
    background: var(--primary-color);
    transition: width 0.25s ease;
  }

  &__actions {
    margin-top: auto;
    padding-top: 4px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__btn-main {
    flex: 1;
    white-space: nowrap;
  }

  &__btn-sub {
    white-space: nowrap;
  }
}

.stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 42px 20px;
  border-radius: 16px;
  background: var(--aside-bg-color);
  border: 1px dashed var(--el-border-color-light);

  &__img {
    width: 72px;
    height: 72px;
    border-radius: 14px;
    object-fit: cover;
    opacity: 0.72;
    margin-bottom: 4px;
  }

  &__title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--font-color);
  }

  &__desc {
    margin: 0 0 6px;
    font-size: 13px;
    color: var(--font-unactive-color);
  }
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;

  &__title {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
    color: var(--font-color);
  }

  &__sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--font-unactive-color);
  }
}

/* ── 资料与密码双栏 Bento ──────────────────────────────────── */
.profile-bento {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.9fr);
  gap: 18px;
  align-items: start;
}

.bento-card {
  padding: 20px 22px;
  border-radius: 16px;
  background: var(--aside-bg-color);
  border: 1px solid var(--el-border-color-lighter);

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }

  &__title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: var(--font-color);
  }

  &__hint {
    font-size: 12px;
    color: var(--font-unactive-color);
  }
}

.security-tag {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;

  &--ok {
    color: var(--primary-color);
    background: rgba(104, 198, 189, 0.14);
  }

  &--warn {
    color: var(--warning-color);
    background: rgba(224, 107, 107, 0.14);
  }
}

.dossier-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;

  &__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--surface-weak);
    font-size: 13px;

    dt {
      color: var(--font-unactive-color);
      flex-shrink: 0;
    }

    dd {
      margin: 0;
      color: var(--font-color);
      font-weight: 500;
      text-align: right;
      word-break: break-all;

      &.mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      }
    }
  }
}

.dossier-actions {
  margin-top: 18px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }
}

.guest-form-tip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px;
  margin-bottom: 16px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--font-color);
  background: rgba(104, 198, 189, 0.1);
  border: 1px solid rgba(104, 198, 189, 0.26);

  &__icon {
    color: var(--primary-color);
    font-size: 15px;
    margin-top: 2px;
    flex-shrink: 0;
  }
}

.update-form {
  width: 100%;
  max-width: 520px;

  :deep(.el-form-item__label) {
    color: var(--font-unactive-color);
  }

  &__footer {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 6px;
  }
}

.avatar-upload {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 18px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--surface-weak);
  border: 1px solid var(--el-border-color-lighter);

  &__actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__tip {
    margin: 0;
    font-size: 12px;
    color: var(--font-unactive-color);
  }
}

/* ── 数据源 ───────────────────────────────────────────────── */
.source-add {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;

  .el-input {
    flex: 1;
    min-width: 200px;
  }

  &__name {
    flex: 0 0 140px;
    min-width: 100px;
  }
}

.source-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 4px 0 6px;
  font-size: 15px;
  font-weight: 600;
  border-left: 4px solid var(--primary-color);
  padding-left: 10px;
}

.source-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 48px;
}

.source-row {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--aside-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  cursor: grab;

  &:active {
    cursor: grabbing;
  }

  &--child {
    background: var(--surface-panel);
  }

  &--off {
    opacity: 0.5;
  }

  &__handle {
    flex-shrink: 0;
    width: 16px;
    color: var(--font-unactive-color);
    letter-spacing: -2px;
    user-select: none;
    font-size: 12px;
  }

  &__avatar {
    flex-shrink: 0;
    background: var(--bg-color);
    color: var(--font-color);
  }

  &__main {
    flex: 1;
    min-width: 0;
  }

  &__title {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
    font-weight: 600;
  }

  &__kind {
    flex-shrink: 0;
    font-size: 11px;
    font-weight: 700;
    color: var(--primary-color);
    border: 1px solid rgba(104, 198, 189, 0.4);
    border-radius: 6px;
    padding: 1px 6px;
  }

  &__name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__url {
    margin-top: 4px;
    font-size: 12px;
    color: var(--font-unactive-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
}

.source-catalog {
  margin-top: 14px;
}

@media (max-width: 900px) {
  .profile-bento {
    grid-template-columns: 1fr;
  }

  .hero-resume {
    max-width: 100%;
    width: 100%;
  }
}

@media (max-width: 640px) {
  .user-hero {
    min-height: 170px;
    border-radius: 16px;

    &__content {
      padding: 24px 16px 16px;
    }

    &__identity {
      gap: 14px;
    }

    &__name {
      font-size: 20px;
    }
  }

  .showcase-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .anime-card__remove {
    opacity: 1;
  }

  .collect-search {
    width: 100%;
  }
}
</style>
