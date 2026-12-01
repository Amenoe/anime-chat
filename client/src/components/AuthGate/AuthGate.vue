<template>
  <div class="auth-gate">
    <div class="auth-gate__card">
      <div class="auth-gate__icon">
        <slot name="icon">
          <el-icon><Lock /></el-icon>
        </slot>
      </div>
      <h2 class="auth-gate__title">{{ title }}</h2>
      <p v-if="desc" class="auth-gate__desc">{{ desc }}</p>
      <p v-if="hint" class="auth-gate__hint">{{ hint }}</p>
      <el-button type="primary" size="large" :icon="Key" @click="onLoginClick">
        {{ buttonText }}
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Key, Lock } from '@element-plus/icons-vue'
import { useLoginStore } from '@/stores/modules/login'

const props = withDefaults(
  defineProps<{
    title: string
    desc?: string
    hint?: string
    buttonText?: string
    redirect?: string
  }>(),
  {
    desc: '',
    hint: '',
    buttonText: '立即登录',
    redirect: '',
  },
)

const loginStore = useLoginStore()

function onLoginClick() {
  loginStore.requestLogin(props.redirect || undefined)
}
</script>

<style scoped lang="less">
.auth-gate {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding: 24px 16px;
  box-sizing: border-box;

  &__card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    width: 100%;
    max-width: 440px;
    padding: 36px 28px;
    text-align: center;
    border-radius: 16px;
    background: var(--aside-bg-color);
    border: 1px solid var(--el-border-color-lighter);
    box-shadow: 0 12px 32px var(--shadow-color);
  }

  &__icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 60px;
    height: 60px;
    margin-bottom: 4px;
    border-radius: 16px;
    font-size: 30px;
    color: var(--primary-color);
    background: rgba(104, 198, 189, 0.12);
  }

  &__title {
    margin: 0;
    font-size: 20px;
    font-weight: 700;
    color: var(--font-color);
  }

  &__desc {
    margin: 0;
    max-width: 360px;
    font-size: 13px;
    line-height: 1.7;
    color: var(--font-unactive-color);
  }

  &__hint {
    margin: 0 0 8px;
    font-size: 12px;
    color: var(--font-unactive-color);
    opacity: 0.75;
  }
}
</style>
