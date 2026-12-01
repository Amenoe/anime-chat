/**
 * 核心业务与运维基建端到端验收脚本（真实打接口，非 mock）
 *
 * 用法：先启动后端，再执行
 *   node scripts/core-e2e.mjs
 *   BASE=http://127.0.0.1:3000/api node scripts/core-e2e.mjs
 *
 * 覆盖：
 *   1. 公开健康检查 `GET /api/health`
 *   2. 管理端系统监控 `GET /api/admin/system/health`（匿名 401 / 非 root 403 / root 200）
 *   3. 管理端白名单系统配置热改 `GET/PATCH /api/admin/config`（越权/白名单/热改并还原）
 *   4. 公开放映室大厅 `GET /api/rooms/public`（未登录可见 / 私人点播室不泄露 / 无密码 / LIKE 转义）
 *   5. 追番状态闭环 `POST/PATCH /api/user-anime`（wish → watching → done、重看不回退进度）
 *
 * 所有测试数据在结束或异常时自动清理，库不留脏数据。退出码非 0 表示有用例失败。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE || 'http://127.0.0.1:3000/api';
const TAG = Date.now().toString().slice(-6);
const ROOT_USER = `ce2r${TAG}`;
const NORMAL_USER = `ce2u${TAG}`;
const PASSWORD = 'test1234';
const TEST_BANGUMI_ID = 900000 + Number(TAG);

let pass = 0;
let fail = 0;

let rootId = '';
let normalId = '';
const createdRoomIds = [];
let originalDailyQuota = null;
let rootTok = '';

function check(name, ok, extra = '') {
  if (ok) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name} ${extra}`);
  }
}

async function call(method, path, { body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 空响应 */
  }
  return { status: res.status, json, data: json?.data };
}

function loadDbConfig() {
  const env = {};
  const envFile = join(HERE, '..', '.env.development');
  if (existsSync(envFile)) {
    const text = readFileSync(envFile, 'utf8');
    for (const line of text.split('\n')) {
      const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
      if (m) env[m[1]] = m[2];
    }
  }
  for (const key of [
    'DB_HOST',
    'DB_PORT',
    'DB_USERNAME',
    'DB_PASSWORD',
    'DB_DATABASE',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}
const DB = loadDbConfig();

function sql(query) {
  const args = [
    '-N',
    '-B',
    '-h',
    DB.DB_HOST || '127.0.0.1',
    '-P',
    DB.DB_PORT || '3306',
    '-u',
    DB.DB_USERNAME || 'root',
    DB.DB_DATABASE || 'anime_chat',
    '-e',
    query,
  ];
  return execFileSync('mysql', args, {
    encoding: 'utf8',
    env: { ...process.env, MYSQL_PWD: DB.DB_PASSWORD || '' },
  }).trim();
}

async function cleanup() {
  try {
    if (originalDailyQuota !== null && rootTok) {
      await call('PATCH', '/admin/config/ai.dailyQuota', {
        token: rootTok,
        body: { value: originalDailyQuota },
      });
    }
  } catch {
    /* 尽力还原配置 */
  }
  try {
    if (createdRoomIds.length > 0) {
      const inList = createdRoomIds.map((id) => `'${id}'`).join(',');
      sql(`DELETE FROM group_user_map WHERE group_id IN (${inList})`);
      sql(`DELETE FROM group_message WHERE group_id IN (${inList})`);
      sql(`DELETE FROM \`group\` WHERE group_id IN (${inList})`);
    }
    const uids = [rootId, normalId].filter(Boolean);
    if (uids.length > 0) {
      const inList = uids.map((id) => `'${id}'`).join(',');
      sql(`DELETE FROM user_anime WHERE user_id IN (${inList})`);
      sql(`DELETE FROM refresh_token WHERE user_id IN (${inList})`);
    }
    sql(
      `DELETE FROM admin_audit_log WHERE actor_username IN ('${ROOT_USER}','${NORMAL_USER}')`,
    );
    sql(
      `DELETE FROM system_config WHERE update_by IN ('${ROOT_USER}','${NORMAL_USER}')`,
    );
    sql(
      `DELETE FROM \`user\` WHERE username IN ('${ROOT_USER}','${NORMAL_USER}')`,
    );
  } catch (err) {
    console.error('清理测试数据时出错:', err.message);
  }
}

const main = async () => {
  console.log(`\n== 目标 ${BASE} · 测试账号 ${ROOT_USER} / ${NORMAL_USER} ==`);

  // ── 1. 公开健康检查 ─────────────────────────────────────────
  console.log('\n-- 1. 健康检查 --');
  const pubHealth = await call('GET', '/health');
  check(
    'GET /api/health 返回 200 且 database.ok=true',
    pubHealth.status === 200 &&
      pubHealth.data?.status === 'ok' &&
      pubHealth.data?.checks?.database?.ok === true,
    JSON.stringify(pubHealth.json),
  );

  // ── 准备账号 ────────────────────────────────────────────────
  for (const [u, nick] of [
    [ROOT_USER, '核心root'],
    [NORMAL_USER, '核心用户'],
  ]) {
    const g = await call('POST', '/auth/guest');
    const uid = g.data?.user_id;
    const tok = g.data?.accessToken;
    const upd =
      uid && tok
        ? await call('PATCH', `/user/${uid}`, {
            token: tok,
            body: { username: u, password: PASSWORD, nickname: nick },
          })
        : { status: g.status, json: g.json };
    check(
      `建号 ${u}`,
      (g.status === 200 || g.status === 201) && upd.status === 200,
      JSON.stringify(upd.json),
    );
  }
  sql(`UPDATE \`user\` SET role='root' WHERE username='${ROOT_USER}'`);

  const rootLogin = await call('POST', '/auth/login', {
    body: { username: ROOT_USER, password: PASSWORD },
  });
  rootTok = rootLogin.data?.accessToken || '';
  rootId = rootLogin.data?.user?.user_id || '';
  check('root 登录成功', !!rootTok && !!rootId);

  const normalLogin = await call('POST', '/auth/login', {
    body: { username: NORMAL_USER, password: PASSWORD },
  });
  const normalTok = normalLogin.data?.accessToken || '';
  normalId = normalLogin.data?.user?.user_id || '';
  check('普通用户登录成功', !!normalTok && !!normalId);

  // ── 2. 管理端系统健康监控 ───────────────────────────────────
  console.log('\n-- 2. 系统监控 --');
  const anonSys = await call('GET', '/admin/system/health');
  check(
    '匿名访问 /admin/system/health → 401',
    anonSys.status === 401,
    `实际 ${anonSys.status}`,
  );

  const userSys = await call('GET', '/admin/system/health', {
    token: normalTok,
  });
  check(
    '非 root 访问 /admin/system/health → 403',
    userSys.status === 403,
    `实际 ${userSys.status}`,
  );

  const rootSys = await call('GET', '/admin/system/health', { token: rootTok });
  check(
    'root 可读取系统监控（含 database/memory/disk/directories）',
    rootSys.status === 200 &&
      rootSys.data?.database?.ok === true &&
      typeof rootSys.data?.memory?.rssBytes === 'number' &&
      Array.isArray(rootSys.data?.directories) &&
      rootSys.data.directories.length === 3,
    JSON.stringify(rootSys.json).slice(0, 200),
  );

  // ── 3. 白名单系统配置热改 ───────────────────────────────────
  console.log('\n-- 3. 系统配置热改 --');
  const userCfg = await call('GET', '/admin/config', { token: normalTok });
  check(
    '非 root 访问 /admin/config → 403',
    userCfg.status === 403,
    `实际 ${userCfg.status}`,
  );

  const listCfg = await call('GET', '/admin/config', { token: rootTok });
  const quotaItem = (listCfg.data || []).find((i) => i.key === 'ai.dailyQuota');
  check(
    'root 可读取白名单配置列表',
    listCfg.status === 200 && !!quotaItem,
    JSON.stringify(listCfg.json).slice(0, 160),
  );
  originalDailyQuota = quotaItem?.value ?? 50;

  const badKey = await call('PATCH', '/admin/config/DB_PASSWORD', {
    token: rootTok,
    body: { value: 'hacked' },
  });
  check(
    '非白名单键被拒 400',
    badKey.status === 400,
    `实际 ${badKey.status}`,
  );

  const nextQuota = originalDailyQuota === 77 ? 88 : 77;
  const updCfg = await call('PATCH', '/admin/config/ai.dailyQuota', {
    token: rootTok,
    body: { value: nextQuota },
  });
  check(
    '白名单配置热改成功',
    updCfg.status === 200 && updCfg.data?.value === nextQuota,
    JSON.stringify(updCfg.json),
  );

  // ── 4. 公开放映室大厅 ───────────────────────────────────────
  console.log('\n-- 4. 公开放映室大厅 --');
  const pubRoomName = `大厅e2e_${TAG}`;
  const pubRoom = await call('POST', '/rooms', {
    token: normalTok,
    body: {
      anime_id: TEST_BANGUMI_ID,
      episode_sort: 2,
      group_name: pubRoomName,
      cover: 'https://lain.bgm.tv/pic/cover/l/test.jpg',
    },
  });
  if (pubRoom.data?.group_id) createdRoomIds.push(pubRoom.data.group_id);
  check(
    '创建公开放映室成功并回填 cover',
    (pubRoom.status === 200 || pubRoom.status === 201) &&
      pubRoom.data?.cover === 'https://lain.bgm.tv/pic/cover/l/test.jpg',
    JSON.stringify(pubRoom.json),
  );

  const vodRoom = await call('POST', '/rooms/vod', {
    token: normalTok,
    body: { name: `私密点播_${TAG}` },
  });
  if (vodRoom.data?.group_id) createdRoomIds.push(vodRoom.data.group_id);
  check(
    '创建私人点播室成功',
    (vodRoom.status === 200 || vodRoom.status === 201) &&
      vodRoom.data?.is_public === 0,
    JSON.stringify(vodRoom.json),
  );

  const lobby = await call(
    'GET',
    `/rooms/public?limit=20&q=${encodeURIComponent(TAG)}`,
  );
  const items = lobby.data || [];
  check(
    '未登录可查公开放映室，包含公开房且不含私密点播室',
    lobby.status === 200 &&
      items.some((r) => r.group_id === pubRoom.data?.group_id) &&
      !items.some((r) => r.group_id === vodRoom.data?.group_id) &&
      !JSON.stringify(lobby.json).includes('"password"'),
    JSON.stringify(lobby.json).slice(0, 200),
  );

  const wild = await call('GET', '/rooms/public?q=%25%25%25');
  check(
    '公开放映室搜索 LIKE 通配符已转义',
    wild.status === 200 && Array.isArray(wild.data) && wild.data.length === 0,
    `实际 length=${wild.data?.length}`,
  );

  // ── 5. 追番状态自动流转 ─────────────────────────────────────
  console.log('\n-- 5. 追番状态闭环 --');
  const addWish = await call('POST', '/user-anime', {
    token: normalTok,
    body: {
      bangumi_id: TEST_BANGUMI_ID,
      status: 'wish',
      title: `测试番_${TAG}`,
      total_episodes: 12,
    },
  });
  check(
    '收藏为想看（wish）',
    (addWish.status === 200 || addWish.status === 201) &&
      addWish.data?.status === 'wish',
    JSON.stringify(addWish.json),
  );

  const ep1 = await call('PATCH', `/user-anime/${TEST_BANGUMI_ID}`, {
    token: normalTok,
    body: { watched_episode: 1 },
  });
  check(
    '上报第 1 话自动推进 wish → watching',
    ep1.status === 200 &&
      ep1.data?.status === 'watching' &&
      ep1.data?.watched_episode === 1,
    JSON.stringify(ep1.json),
  );

  const ep12 = await call('PATCH', `/user-anime/${TEST_BANGUMI_ID}`, {
    token: normalTok,
    body: { watched_episode: 12 },
  });
  check(
    '上报最后一话自动推进 → done',
    ep12.status === 200 &&
      ep12.data?.status === 'done' &&
      ep12.data?.watched_episode === 12,
    JSON.stringify(ep12.json),
  );

  const rewatch = await call('PATCH', `/user-anime/${TEST_BANGUMI_ID}`, {
    token: normalTok,
    body: { watched_episode: 3 },
  });
  check(
    '重看旧集不回退进度与完成状态',
    rewatch.status === 200 &&
      rewatch.data?.status === 'done' &&
      rewatch.data?.watched_episode === 12,
    JSON.stringify(rewatch.json),
  );

  await cleanup();
  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
};

main().catch(async (e) => {
  console.error('\n脚本异常:', e.message);
  await cleanup();
  process.exit(1);
});
