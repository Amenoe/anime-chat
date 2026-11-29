#!/usr/bin/env node
/**
 * 生产环境轻量健康 & 磁盘巡检脚本（零依赖，供 crontab / 运维手工调用）
 *
 * 用法：
 *   node scripts/ops/health-check.mjs
 *   HEALTH_URL=http://127.0.0.1:3000/api/health DISK_WARN_PCT=85 node scripts/ops/health-check.mjs
 *   ALERT_WEBHOOK_URL=https://... node scripts/ops/health-check.mjs
 *
 * 退出码：
 *   0  全部正常
 *   1  接口探活失败或磁盘超过阈值（若配置了 ALERT_WEBHOOK_URL 会同时推送 JSON 告警）
 */
import { statfs } from 'node:fs/promises';
import { hostname } from 'node:os';

const HEALTH_URL = process.env.HEALTH_URL || 'http://127.0.0.1:3000/api/health';
const DISK_PATH = process.env.DISK_PATH || '/';
const DISK_WARN_PCT = Number(process.env.DISK_WARN_PCT || 85);
const TIMEOUT_MS = Number(process.env.HEALTH_TIMEOUT_MS || 5000);
const WEBHOOK_URL = (process.env.ALERT_WEBHOOK_URL || '').trim();

const issues = [];
const report = {
  host: hostname(),
  time: new Date().toISOString(),
  healthUrl: HEALTH_URL,
  api: { ok: false },
  disk: { path: DISK_PATH, ok: true },
};

async function checkApi() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const start = Date.now();
  try {
    const res = await fetch(HEALTH_URL, { signal: controller.signal });
    const latencyMs = Date.now() - start;
    const body = await res.json().catch(() => null);
    const ok = res.status === 200 && body?.data?.status === 'ok';
    report.api = {
      ok,
      status: res.status,
      latencyMs,
      dbLatencyMs: body?.data?.checks?.database?.latencyMs,
    };
    if (!ok) {
      issues.push(
        `API 健康检查失败: HTTP ${res.status} (${body?.message || 'unexpected body'})`,
      );
    }
  } catch (err) {
    report.api = {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
    issues.push(`API 不可达 (${HEALTH_URL}): ${report.api.error}`);
  } finally {
    clearTimeout(timer);
  }
}

async function checkDisk() {
  try {
    const st = await statfs(DISK_PATH);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPct =
      totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
    const ok = usedPct < DISK_WARN_PCT;
    report.disk = {
      path: DISK_PATH,
      ok,
      usedPct,
      freeGb: Math.round((freeBytes / 1024 ** 3) * 100) / 100,
      totalGb: Math.round((totalBytes / 1024 ** 3) * 100) / 100,
      thresholdPct: DISK_WARN_PCT,
    };
    if (!ok) {
      issues.push(
        `磁盘使用率过高 (${DISK_PATH}): ${usedPct}% >= ${DISK_WARN_PCT}% (剩余 ${report.disk.freeGb} GiB)`,
      );
    }
  } catch (err) {
    report.disk = {
      path: DISK_PATH,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    issues.push(`磁盘检查失败 (${DISK_PATH}): ${report.disk.error}`);
  }
}

async function notifyWebhook() {
  if (!WEBHOOK_URL || issues.length === 0) return;
  const text = `[anime-chat 告警] ${report.host}\n${issues.map((i) => `- ${i}`).join('\n')}`;
  try {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'text',
        text: { content: text },
        content: text,
        report,
        issues,
      }),
    });
  } catch (err) {
    console.error(
      '[health-check] webhook 推送失败:',
      err instanceof Error ? err.message : err,
    );
  }
}

await Promise.all([checkApi(), checkDisk()]);

if (issues.length > 0) {
  console.error(JSON.stringify({ ok: false, issues, report }));
  await notifyWebhook();
  process.exit(1);
}

console.log(JSON.stringify({ ok: true, report }));
process.exit(0);
