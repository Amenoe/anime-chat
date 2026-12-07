#!/usr/bin/env bash
# 在**服务器上**执行的发布脚本，由 scripts/deploy/deploy.sh 通过 SSH 调用：
#   bash --noprofile --norc -s -- <产物包> <commit> <APP_DIR>
#
# 步骤：校验产物 → 备份现有 dist → 依赖变更时安装 → 原子切换 dist → 重启 → 健康检查。
# 健康检查不通过会自动回滚到发布前的 dist 与 lock 文件。
set -euo pipefail

# systemd 服务用的是 /usr/local/bin/node（v24.22.2 → /opt/nodejs），
# 但不同登录方式的 PATH 可能把 nvm 的 node 顶到前面。统一把系统路径排前面，
# 保证「装依赖」和「跑服务」是同一个 node。
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH}"

DEPLOY_ENV=${DEPLOY_ENV:-production}
case "$DEPLOY_ENV" in
  production)
    DEFAULT_APP_DIR=/www/wwwroot/anime-chat
    DEFAULT_DEPLOY_ROOT=/www/wwwroot/.anime-chat-deploy
    DEFAULT_KEEP_RELEASES=5
    DEFAULT_SERVICE=anime-chat-server
    DEFAULT_HEALTH_URL=http://127.0.0.1:3000/api/health
    DEFAULT_AUTO_STOP_AFTER=""
    DEFAULT_STOP_TEST_AFTER_PROD=true
    PNPM_INSTALL_FLAGS=(--frozen-lockfile)
    ;;
  test)
    DEFAULT_APP_DIR=/www/wwwroot/anime-chat-test
    DEFAULT_DEPLOY_ROOT=/www/wwwroot/.anime-chat-test-deploy
    DEFAULT_KEEP_RELEASES=2
    DEFAULT_SERVICE=anime-chat-server-test
    DEFAULT_HEALTH_URL=http://127.0.0.1:3001/api/health
    DEFAULT_AUTO_STOP_AFTER=6h
    DEFAULT_STOP_TEST_AFTER_PROD=false
    # 测试环境仅装运行依赖，借助 pnpm 全局硬链接省出 ~80MB 磁盘与安装时间
    PNPM_INSTALL_FLAGS=(--frozen-lockfile --prod)
    ;;
  *)
    printf '\033[31m✗ 不支持的 DEPLOY_ENV=%s（仅支持 production / test）\033[0m\n' "$DEPLOY_ENV" >&2
    exit 1
    ;;
esac

PKG=${1:?用法: remote-deploy.sh <tar包> <commit> [APP_DIR]}
COMMIT=${2:-unknown}
APP_DIR=${3:-$DEFAULT_APP_DIR}

DEPLOY_ROOT=${DEPLOY_ROOT:-$DEFAULT_DEPLOY_ROOT}
RELEASES="$DEPLOY_ROOT/releases"
KEEP_RELEASES=${KEEP_RELEASES:-$DEFAULT_KEEP_RELEASES}
SERVICE=${SERVICE:-$DEFAULT_SERVICE}
HEALTH_URL=${HEALTH_URL:-$DEFAULT_HEALTH_URL}
HEALTH_TIMEOUT=45
AUTO_STOP_AFTER=${AUTO_STOP_AFTER:-$DEFAULT_AUTO_STOP_AFTER}
STOP_TEST_AFTER_PROD_DEPLOY=${STOP_TEST_AFTER_PROD_DEPLOY:-$DEFAULT_STOP_TEST_AFTER_PROD}

STAMP=$(date +%Y%m%d-%H%M%S)
RELEASE="$RELEASES/$STAMP-$COMMIT"
STAGE="$DEPLOY_ROOT/staging-$STAMP"

log() { printf '\033[36m▶ %s\033[0m\n' "$*"; }
ok() { printf '\033[32m✓ %s\033[0m\n' "$*"; }
warn() { printf '\033[33m! %s\033[0m\n' "$*" >&2; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

cleanup() {
  rm -rf "$STAGE"
  rm -f "$PKG"
}
trap cleanup EXIT

# ---------- 0. 校验 ----------
[ -f "$PKG" ] || die "找不到产物包 $PKG"
[ -d "$APP_DIR" ] || die "项目目录不存在：$APP_DIR"

mkdir -p "$DEPLOY_ROOT" "$RELEASES" "$RELEASE" "$STAGE"
tar tzf "$PKG" >/dev/null 2>&1 || die "产物包损坏，无法解压"
tar xzf "$PKG" -C "$STAGE"
[ -f "$STAGE/client/dist/index.html" ] || die "产物缺少 client/dist/index.html"
[ -f "$STAGE/server/dist/main.js" ] || die "产物缺少 server/dist/main.js"

PNPM=$(command -v pnpm || true)
if [ -z "$PNPM" ] && [ -x /usr/local/bin/pnpm ]; then PNPM=/usr/local/bin/pnpm; fi

log "node $(node -v 2>/dev/null || echo 未知)（$(command -v node || echo 未找到)），pnpm $("$PNPM" -v 2>/dev/null || echo 未知)"

OLD_LOCK=""
if [ -f "$APP_DIR/server/pnpm-lock.yaml" ]; then
  OLD_LOCK=$(sha256sum "$APP_DIR/server/pnpm-lock.yaml" | cut -d' ' -f1)
fi
NEW_LOCK=$(sha256sum "$STAGE/server/pnpm-lock.yaml" | cut -d' ' -f1)
NEED_INSTALL=false
if [ "$OLD_LOCK" != "$NEW_LOCK" ] || [ ! -d "$APP_DIR/server/node_modules" ]; then
  NEED_INSTALL=true
fi

log "发布 [${DEPLOY_ENV}] commit ${COMMIT}（服务：${SERVICE}，备份目录：${RELEASE}）"

# ---------- 1. 备份 ----------
if [ -d "$APP_DIR/client/dist" ]; then
  cp -a "$APP_DIR/client/dist" "$RELEASE/client-dist"
fi
if [ -d "$APP_DIR/server/dist" ]; then
  cp -a "$APP_DIR/server/dist" "$RELEASE/server-dist"
fi
cp -a "$APP_DIR/server/pnpm-lock.yaml" "$RELEASE/server-pnpm-lock.yaml" 2>/dev/null || true
cp -a "$APP_DIR/server/package.json" "$RELEASE/server-package.json" 2>/dev/null || true

restore_lock() {
  [ -f "$RELEASE/server-pnpm-lock.yaml" ] &&
    cp "$RELEASE/server-pnpm-lock.yaml" "$APP_DIR/server/pnpm-lock.yaml" || true
  [ -f "$RELEASE/server-package.json" ] &&
    cp "$RELEASE/server-package.json" "$APP_DIR/server/package.json" || true
}

# ---------- 2. 依赖 ----------
if [ "$NEED_INSTALL" = true ]; then
  log "依赖文件有变化，同步 lock/package 并安装依赖"
  cp "$STAGE/server/package.json" "$APP_DIR/server/package.json"
  cp "$STAGE/server/pnpm-lock.yaml" "$APP_DIR/server/pnpm-lock.yaml"
  if [ -z "$PNPM" ]; then
    restore_lock
    die "服务器上找不到 pnpm，无法安装依赖（线上未变更）"
  fi
  if ! (cd "$APP_DIR/server" && "$PNPM" install "${PNPM_INSTALL_FLAGS[@]}"); then
    restore_lock
    die "依赖安装失败，已恢复 lock 文件（线上未变更）"
  fi
  ok "依赖安装完成"
else
  # lock 没变也要同步 package.json，保证与本次构建一致
  cp "$STAGE/server/package.json" "$APP_DIR/server/package.json"
  log "依赖未变化，跳过安装"
fi

# ---------- 3. 原子切换 dist ----------
swap_dist() {
  local src=$1 dst=$2
  rm -rf "$dst.new" "$dst.old"
  cp -a "$src" "$dst.new"
  # 产物可能带着构建机/打包机的属主，统一归 root，权限放行读+执行
  chown -R root:root "$dst.new"
  chmod -R a+rX "$dst.new"
  # 清掉 macOS 打包可能残留的 AppleDouble 文件
  find "$dst.new" -name '._*' -delete
  if [ -d "$dst" ]; then mv "$dst" "$dst.old"; fi
  mv "$dst.new" "$dst"
  rm -rf "$dst.old"
}

log "切换前端产物"
if ! swap_dist "$STAGE/client/dist" "$APP_DIR/client/dist"; then
  warn "前端产物切换失败"
  exit 1
fi
log "切换后端产物"
if ! swap_dist "$STAGE/server/dist" "$APP_DIR/server/dist"; then
  die "后端产物切换失败"
fi

# ---------- 3.5 聊天媒体持久目录 ----------
# 图片/语音写在 server/uploads（不在 dist 里，切换产物不会丢）。
# 首次部署需要创建，并交给服务运行用户，否则 anime 用户无写权限、上传会 500。
SVC_USER=$(systemctl show "$SERVICE" -p User --value 2>/dev/null || true)
[ -n "$SVC_USER" ] || SVC_USER=root
mkdir -p "$APP_DIR/server/uploads/chat"
chown -R "$SVC_USER:$SVC_USER" "$APP_DIR/server/uploads" 2>/dev/null ||
  warn "聊天上传目录 chown 失败（服务用户：$SVC_USER）"
chmod -R u+rwX "$APP_DIR/server/uploads" 2>/dev/null || true

# ---------- 4. 重启与健康检查 ----------
wait_healthy() {
  local start=$SECONDS code
  while ((SECONDS - start < HEALTH_TIMEOUT)); do
    if systemctl is-active --quiet "$SERVICE"; then
      code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$HEALTH_URL" 2>/dev/null || true)
      if [ "$code" = "200" ]; then return 0; fi
    fi
    sleep 2
  done
  return 1
}

rollback() {
  warn "回滚到发布前版本"
  if [ ! -d "$RELEASE/server-dist" ]; then
    warn "无历史备份可回滚（首次部署失败），停止 $SERVICE 以便排查：journalctl -u $SERVICE -n 200 --no-pager"
    systemctl stop "$SERVICE" 2>/dev/null || true
    return 0
  fi
  if [ -d "$RELEASE/client-dist" ]; then
    rm -rf "$APP_DIR/client/dist"
    cp -a "$RELEASE/client-dist" "$APP_DIR/client/dist"
  fi
  rm -rf "$APP_DIR/server/dist"
  cp -a "$RELEASE/server-dist" "$APP_DIR/server/dist"
  restore_lock
  if [ "$NEED_INSTALL" = true ] && [ -n "$PNPM" ]; then
    (cd "$APP_DIR/server" && "$PNPM" install "${PNPM_INSTALL_FLAGS[@]}") ||
      warn "回滚时依赖安装失败，请人工处理"
  fi
  systemctl restart "$SERVICE" || true
  if wait_healthy; then
    ok "已回滚，服务恢复"
  else
    warn "回滚后仍不健康，请立即人工介入：journalctl -u $SERVICE -n 200 --no-pager"
  fi
}

log "重启 $SERVICE"
if ! systemctl restart "$SERVICE"; then
  rollback
  die "服务重启失败"
fi

if wait_healthy; then
  ok "$SERVICE 已启动并通过健康检查"
else
  rollback
  die "健康检查未通过（$HEALTH_TIMEOUT 秒），已回滚"
fi

# ---------- 4.5 按需休眠 / 生产发布后自动释放测试服 ----------
if [ "$DEPLOY_ENV" = "test" ]; then
  AUTO_STOP_UNIT="${SERVICE}-autostop"
  systemctl stop "${AUTO_STOP_UNIT}.timer" 2>/dev/null || true
  systemctl reset-failed "${AUTO_STOP_UNIT}.timer" "${AUTO_STOP_UNIT}.service" 2>/dev/null || true
  case "${AUTO_STOP_AFTER,,}" in
    ""|0|off|false|none)
      log "已禁用测试服自动休眠（验收后可手工执行：systemctl stop ${SERVICE}）"
      ;;
    *)
      if command -v systemd-run >/dev/null 2>&1 && \
         systemd-run --unit="$AUTO_STOP_UNIT" --on-active="$AUTO_STOP_AFTER" \
           --description="Auto-stop ${SERVICE} after ${AUTO_STOP_AFTER} to save 2C2G RAM" \
           /bin/systemctl stop "$SERVICE" >/dev/null 2>&1; then
        log "已安排 ${AUTO_STOP_AFTER} 后自动停机 ${SERVICE}（取消：systemctl stop ${AUTO_STOP_UNIT}.timer）"
      else
        warn "自动停机定时器注册失败（不影响本次部署），验收后可手工执行：systemctl stop ${SERVICE}"
      fi
      ;;
  esac
elif [ "$DEPLOY_ENV" = "production" ] && [ "$STOP_TEST_AFTER_PROD_DEPLOY" = "true" ]; then
  systemctl stop anime-chat-server-test-autostop.timer 2>/dev/null || true
  systemctl reset-failed anime-chat-server-test-autostop.timer anime-chat-server-test-autostop.service 2>/dev/null || true
  if systemctl is-active --quiet anime-chat-server-test 2>/dev/null; then
    log "生产发布成功，自动停掉测试服务 anime-chat-server-test 以释放内存"
    systemctl stop anime-chat-server-test || warn "停止 anime-chat-server-test 失败（不影响生产）"
  fi
fi

# ---------- 5. 收尾 ----------
cat >"$DEPLOY_ROOT/last-deploy.json" <<EOF
{"env":"$DEPLOY_ENV","commit":"$COMMIT","time":"$(date -Is)","release":"$RELEASE","service":"$SERVICE"}
EOF
echo "$(date -Is) env=$DEPLOY_ENV commit=$COMMIT release=$RELEASE" >>"$DEPLOY_ROOT/history.log"

# 只保留最近 KEEP_RELEASES 份备份
COUNT=$(find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | wc -l)
if [ "$COUNT" -gt "$KEEP_RELEASES" ]; then
  find "$RELEASES" -mindepth 1 -maxdepth 1 -type d | sort |
    head -n $((COUNT - KEEP_RELEASES)) | xargs -r rm -rf
fi

ok "部署完成：$COMMIT"
