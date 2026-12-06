<template>
  <el-dialog
    v-model="dialogVisible"
    class="login-dialog"
    :title="isLogin ? '切换账号' : '用户登录'"
    center
    :close-on-click-modal="false"
    @open="onOpen"
  >
    <el-alert
      v-if="isLogin && !hasPassword"
      class="login-guest-tip"
      type="warning"
      :closable="false"
      show-icon
      title="当前为随机游客账号且未设置密码，切换账号后将无法登回当前账号"
    />
    <el-form
      ref="loginRef"
      label-position="left"
      class="login-form"
      :rules="loginRules"
      :model="loginForm"
      @keyup.enter="loginClick"
    >
      <el-form-item prop="username">
        <el-input
          v-model="loginForm.username"
          prefix-icon="User"
          placeholder="请输入用户名（支持中文或英文账号）"
        ></el-input>
      </el-form-item>
      <el-form-item prop="password">
        <el-input
          v-model="loginForm.password"
          prefix-icon="Lock"
          placeholder="请输入密码"
          show-password
        ></el-input>
      </el-form-item>
      <el-button type="primary" :loading="loggingIn" @click="loginClick">
        {{ isLogin ? '立即切换' : '立即登录' }}
      </el-button>
    </el-form>
  </el-dialog>
</template>

<script setup lang="ts">
import { notify } from '@/utils/notify'
import { useLoginStore } from '@/stores/modules/login'
import { appConfirm } from '@/composables/useConfirm'
import type { FormInstance } from 'element-plus'

const dialogVisible = ref(false)
const loginStore = useLoginStore()
const router = useRouter()
const route = useRoute()

const loginRef = ref<FormInstance>()
const isLogin = computed(() => loginStore.token !== '')
const hasPassword = computed(() => loginStore.hasPassword)

const loginForm = ref({
  username: '',
  password: '',
})

const loginRules = {
  username: [{ required: true, trigger: 'blur', message: '请输入您的账号' }],
  password: [{ required: true, trigger: 'blur', message: '请输入您的密码' }],
}

function onOpen() {
  loginForm.value.username = ''
  loginForm.value.password = ''
  void nextTick(() => loginRef.value?.clearValidate())
}

const loggingIn = ref(false)
const loginClick = () => {
  loginRef.value?.validate(async (valid) => {
    if (!valid || loggingIn.value) return

    if (isLogin.value && !hasPassword.value) {
      const ok = await appConfirm({
        title: '确认切换账号',
        message: '当前为未设置密码的游客账号，切换后将无法再登回当前游客账号，确定继续吗？',
        confirmText: '继续切换',
        type: 'danger',
      })
      if (!ok) return
    }

    loggingIn.value = true
    const switching = isLogin.value
    try {
      const payload = {
        username: loginForm.value.username.trim(),
        password: loginForm.value.password,
      }
      if (switching) {
        await loginStore.switchAccountAction(payload)
      } else {
        await loginStore.loginAction(payload)
      }
      dialogVisible.value = false
      notify({
        type: 'success',
        title: switching ? '切换账号成功' : '登录成功',
      })
      const redirect = loginStore.consumePendingRedirect()
      if (redirect && redirect !== route.fullPath) {
        router.push(redirect)
      }
    } catch {
      // 错误已由 axios 拦截器提示
    } finally {
      loggingIn.value = false
    }
  })
}

defineExpose({
  dialogVisible,
})
</script>

<style lang="less">
@input-width: 300px;
@input-height: 35px;
// 因为对话框是使用Teleport渲染的，所以用在全局写样式
.login-dialog {
  width: 400px;
  max-width: 92vw;
  background-color: var(--bg-color);
  border-radius: var(--df-radius);
  .el-dialog__title {
    font-weight: 700;
    color: var(--font-color);
  }

  .login-guest-tip {
    width: @input-width;
    margin: 0 auto 14px;
  }

  .login-form {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;

    .el-input {
      width: @input-width;
      height: @input-height;
    }

    .el-button {
      margin-top: 8px;
      width: @input-width;
      height: @input-height;
      margin-bottom: 8px;
    }
  }
}
</style>
