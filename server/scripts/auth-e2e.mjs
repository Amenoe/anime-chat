/**
 * 游客建号 + 修改用户名密码 + 双 token 鉴权端到端验收脚本（真实打接口，非 mock）
 *
 * 用法：先启动后端，再执行
 *   node scripts/auth-e2e.mjs
 *   BASE=http://127.0.0.1:3000/api node scripts/auth-e2e.mjs
 *
 * 覆盖：注册下线(404) → 游客自动建号(8位短ID / 用户_xxxxxx / has_password=false) →
 *       空密码游客禁登 → 修改用户名(含中文/查重)与宽松密码(如 1234) → 登录 →
 *       accessToken 鉴权 → refreshToken 不能访问业务接口 → 刷新轮换 →
 *       旧 refreshToken 复用被拒并整户吊销 → 登出吊销 → 缺参校验 →
 *       改密吊销全部会话 → 新密码登录 → 删号清理
 *
 * 测试账号会在结束时删除，本地库不留数据。退出码非 0 表示有用例失败。
 */
const BASE = process.env.BASE || 'http://127.0.0.1:3000/api';
const TAG = Date.now().toString().slice(-6);
const USERNAME = `用户_${TAG}`;
const PASSWORD = '1234';
const NEW_PASSWORD = 'pw!';

let pass = 0;
let fail = 0;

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

const main = async () => {
  console.log(`\n== 目标 ${BASE} · 测试账号 ${USERNAME} ==`);

  // 0. 注册接口已下线
  const reg = await call('POST', '/user/register', {
    body: { username: `reg${TAG}`, password: PASSWORD, nickname: 'e2e' },
  });
  check('旧注册接口 POST /user/register 已下线 (404)', reg.status === 404, `实际 ${reg.status}`);

  // 1. 游客自动建号
  const g1 = await call('POST', '/auth/guest');
  const G = g1.data;
  const uid = G?.user_id || G?.user?.user_id;
  check('游客建号返回 200', g1.status === 200, JSON.stringify(g1.json));
  check('user_id 为 8 位去混淆短码', typeof uid === 'string' && /^[2-9a-hjkmnpqrstuvwxyz]{8}$/.test(uid), `实际 ${uid}`);
  check(
    '默认 username 为 用户_xxxxxx',
    typeof G?.username === 'string' && /^用户_[2-9a-hjkmnpqrstuvwxyz]{6}$/.test(G.username),
    `实际 ${G?.username}`,
  );
  check('默认 has_password 为 false', G?.user?.has_password === false, `实际 ${G?.user?.has_password}`);
  check('游客建号直接返回 accessToken', !!G?.accessToken);
  check('游客建号直接返回 refreshToken', !!G?.refreshToken);

  // 未设密码游客不能直接密码登录
  const guestPwdLogin = await call('POST', '/auth/login', {
    body: { username: G.username, password: 'any' },
  });
  check('未设密码游客不可用密码登录', guestPwdLogin.status === 400, `实际 ${guestPwdLogin.status}`);

  // 2. 第二个游客测试用户名重复校验 + POST /auth/guest/discard 立即销毁
  const g2 = await call('POST', '/auth/guest');
  const uid2 = g2.data?.user_id;
  const tok2 = g2.data?.accessToken;
  const dupUpd = await call('PATCH', `/user/${uid2}`, {
    token: tok2,
    body: { username: G.username },
  });
  check('修改为已存在的用户名被拒 400', dupUpd.status === 400, `实际 ${dupUpd.status}`);
  if (uid2 && tok2) {
    const disc = await call('POST', '/auth/guest/discard', { token: tok2 });
    check('游客调用 /auth/guest/discard 返回 discarded=true', disc.status === 200 && disc.data?.discarded === true, JSON.stringify(disc.json));
    const afterDisc = await call('GET', `/user/${uid2}`, { token: tok2 });
    check('销毁后旧游客 accessToken 立即失效 401', afterDisc.status === 401, `实际 ${afterDisc.status}`);
  }

  // 3. 修改用户名（中文）与宽松密码（纯数字 1234）
  const setCred = await call('PATCH', `/user/${uid}`, {
    token: G.accessToken,
    body: { username: USERNAME, nickname: 'e2e测试', password: PASSWORD },
  });
  check('修改用户名与宽松密码成功', setCred.status === 200, JSON.stringify(setCred.json));
  check('设密后 has_password 为 true', setCred.data?.has_password === true, JSON.stringify(setCred.data));
  check('用户名已更新', setCred.data?.username === USERNAME, `实际 ${setCred.data?.username}`);

  // 4. 新用户名+宽松密码登录
  const login = await call('POST', '/auth/login', {
    body: { username: USERNAME, password: PASSWORD },
  });
  const A = login.data;
  check('登录返回 200/201', login.status === 200 || login.status === 201);
  check('返回 accessToken', !!A?.accessToken);
  check('返回 refreshToken', !!A?.refreshToken);
  check('token 为 accessToken 兼容别名', A?.token === A?.accessToken);
  check('登录响应携带 has_password=true', A?.user?.has_password === true);
  check('expiresIn = 7200（2h）', A?.expiresIn === 7200, `实际 ${A?.expiresIn}`);
  check('refreshExpiresIn = 2592000（30d）', A?.refreshExpiresIn === 2592000, `实际 ${A?.refreshExpiresIn}`);

  // 5. accessToken 可访问业务接口
  const me = await call('GET', `/user/${uid}`, { token: A.accessToken });
  check('accessToken 可访问业务接口', me.status === 200 && me.data?.has_password === true);

  // 6. refreshToken 不能访问业务接口（typ 校验）
  const withRefresh = await call('GET', `/user/${uid}`, {
    token: A.refreshToken,
  });
  check('refreshToken 访问业务接口被拒 401', withRefresh.status === 401, `实际 ${withRefresh.status}`);

  // 7. 刷新轮换
  const r1 = await call('POST', '/auth/refresh', {
    body: { refreshToken: A.refreshToken },
  });
  const B = r1.data;
  check('刷新成功', r1.status === 200 || r1.status === 201, JSON.stringify(r1.json));
  check('刷新换发新 refreshToken', !!B?.refreshToken && B.refreshToken !== A.refreshToken);
  check('刷新换发新 accessToken', !!B?.accessToken && B.accessToken !== A.accessToken);
  const afterRefresh = await call('GET', `/user/${uid}`, {
    token: B.accessToken,
  });
  check('新 accessToken 可用', afterRefresh.status === 200);

  // 8. 旧 refreshToken 复用 → 拒绝并整户吊销（泄露检测）
  const reuse = await call('POST', '/auth/refresh', {
    body: { refreshToken: A.refreshToken },
  });
  check('旧 refreshToken 复用被拒 401', reuse.status === 401, `实际 ${reuse.status}`);
  const afterNuke = await call('GET', `/user/${uid}`, { token: B.accessToken });
  check('复用检测后旧 accessToken 仍有效（自然过期）', afterNuke.status === 200);

  // 9. 重新登录 → 主动登出吊销
  const login2 = await call('POST', '/auth/login', {
    body: { username: USERNAME, password: PASSWORD },
  });
  const C = login2.data;
  check('复用吊销后可重新登录', !!C?.refreshToken);
  const out = await call('POST', '/auth/logout', {
    body: { refreshToken: C.refreshToken },
  });
  check('登出返回 revoked=true', out.data?.revoked === true, JSON.stringify(out.json));
  const afterLogout = await call('POST', '/auth/refresh', {
    body: { refreshToken: C.refreshToken },
  });
  check('登出后 refreshToken 失效 401', afterLogout.status === 401, `实际 ${afterLogout.status}`);

  // 10. 参数校验
  const out2 = await call('POST', '/auth/logout', { body: {} });
  check('空 body 登出返回 revoked=false', out2.data?.revoked === false);
  const badRefresh = await call('POST', '/auth/refresh', { body: {} });
  check('缺 refreshToken 刷新返回 400', badRefresh.status === 400, `实际 ${badRefresh.status}`);

  // 11. 改密吊销全部会话（含符号宽松密码）
  const login3 = await call('POST', '/auth/login', {
    body: { username: USERNAME, password: PASSWORD },
  });
  const D = login3.data;
  const upd = await call('PATCH', `/user/${uid}`, {
    body: { password: NEW_PASSWORD },
    token: D.accessToken,
  });
  check('改密成功（宽松密码 pw!）', upd.status === 200, JSON.stringify(upd.json));
  const afterPwd = await call('POST', '/auth/refresh', {
    body: { refreshToken: D.refreshToken },
  });
  check('改密后旧 refreshToken 失效 401', afterPwd.status === 401, `实际 ${afterPwd.status}`);
  const relogin = await call('POST', '/auth/login', {
    body: { username: USERNAME, password: NEW_PASSWORD },
  });
  check('新密码可登录', !!relogin.data?.refreshToken);

  // 12. 已设密账号调用 discard 应被安全护栏拒绝，之后再通过 DELETE 删号清理
  const safeDisc = await call('POST', '/auth/guest/discard', {
    token: relogin.data.accessToken,
  });
  check('已设密账号调用 /auth/guest/discard 被拒且不删号', safeDisc.status === 200 && safeDisc.data?.discarded === false, JSON.stringify(safeDisc.json));
  const cleanup = await call('DELETE', `/user/${uid}`, {
    token: relogin.data.accessToken,
  });
  check('清理测试账号', cleanup.status === 200, `实际 ${cleanup.status}`);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
  process.exit(fail === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error('\n脚本异常（后端是否已启动？）', e.message);
  process.exit(1);
});
