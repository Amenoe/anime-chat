import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import * as fsPromises from 'fs/promises';
import { existsSync } from 'fs';
import { freemem, tmpdir, totalmem } from 'os';
import { join } from 'path';
import { Connection } from 'typeorm';
import {
  aiConfig,
  appConfig,
  qbittorrentConfig,
  transcodeConfig,
} from 'src/core/config/config';

export interface DbCheckResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface PublicHealthView {
  status: 'ok';
  uptimeSec: number;
  timestamp: string;
  checks: {
    database: DbCheckResult;
  };
}

export interface DirUsageView {
  key: string;
  label: string;
  path: string;
  exists: boolean;
  bytes: number;
  files: number;
  truncated?: boolean;
}

export interface DiskHealthView {
  path: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPct: number;
  warning: boolean;
  warnThresholdPct: number;
  error?: string;
}

export interface ServiceProbeView {
  enabled: boolean;
  ok: boolean;
  latencyMs?: number;
  version?: string;
  error?: string;
}

export interface AdminSystemHealthView {
  status: 'ok' | 'degraded';
  uptimeSec: number;
  nodeVersion: string;
  env: string;
  timestamp: string;
  warnings: string[];
  database: DbCheckResult;
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    systemTotalBytes: number;
    systemFreeBytes: number;
    systemUsedPct: number;
  };
  disk: DiskHealthView;
  directories: DirUsageView[];
  services: {
    ai: ServiceProbeView & { configured: boolean };
    qbittorrent: ServiceProbeView;
  };
  runtime: {
    publicRooms: number;
    onlineUsers: number;
  };
}

type StatFsResult = {
  bsize: number;
  blocks: number;
  bavail: number;
};

type StatFsFn = (path: string) => Promise<StatFsResult>;

const DISK_WARN_THRESHOLD_PCT = 85;
const MEMORY_WARN_THRESHOLD_PCT = 90;
const MAX_SCAN_FILES = 3000;
const PROBE_TIMEOUT_MS = 2000;

@Injectable()
export class HealthService {
  private readonly chatMediaDir = join(
    __dirname,
    '..',
    '..',
    'uploads',
    'chat',
  );

  constructor(private readonly connection: Connection) {}

  /** 公开探活接口（部署脚本 / Nginx / 定时巡检用）：校验进程存活与 DB 连通性 */
  async checkPublic(): Promise<PublicHealthView> {
    const database = await this.checkDatabase();
    if (!database.ok) {
      throw new ServiceUnavailableException(
        `服务暂不可用：数据库连接异常（${database.error || 'unknown'}）`,
      );
    }
    return {
      status: 'ok',
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: { database },
    };
  }

  /** 管理端系统健康与资源监控视图（仅 root 可调用） */
  async getSystemHealth(): Promise<AdminSystemHealthView> {
    const hlsCacheDir =
      transcodeConfig.hlsCacheDir || join(tmpdir(), 'anime-chat-hls');
    const diskTarget = existsSync(process.cwd()) ? process.cwd() : '/';

    const [database, disk, directories, ai, qbittorrent, runtime] =
      await Promise.all([
        this.checkDatabase(),
        this.inspectDisk(diskTarget),
        Promise.all([
          this.measureDirectory(
            'chatMedia',
            '聊天媒体（图片/语音）',
            this.chatMediaDir,
          ),
          this.measureDirectory('hlsCache', 'HLS 转码分片缓存', hlsCacheDir),
          this.measureDirectory(
            'btDownloads',
            'BT 下载目录',
            qbittorrentConfig.downloadPath,
          ),
        ]),
        this.probeAiService(),
        this.probeQbittorrent(),
        this.queryRuntimeStats(),
      ]);

    const mem = process.memoryUsage();
    const systemTotalBytes = totalmem();
    const systemFreeBytes = freemem();
    const systemUsedPct =
      systemTotalBytes > 0
        ? Math.round(
            ((systemTotalBytes - systemFreeBytes) / systemTotalBytes) * 1000,
          ) / 10
        : 0;

    const warnings: string[] = [];
    if (!database.ok) {
      warnings.push(`数据库连接异常：${database.error || '不可达'}`);
    }
    if (disk.warning) {
      warnings.push(
        `磁盘使用率过高（${disk.usedPct}% ≥ ${disk.warnThresholdPct}%），请检查 BT 下载与 HLS 缓存`,
      );
    }
    if (systemUsedPct >= MEMORY_WARN_THRESHOLD_PCT) {
      warnings.push(
        `宿主机内存使用率偏高（${systemUsedPct}% ≥ ${MEMORY_WARN_THRESHOLD_PCT}%）`,
      );
    }
    if (ai.enabled && ai.configured && !ai.ok) {
      warnings.push(`AI 服务不可达：${ai.error || '连接失败'}`);
    }
    if (qbittorrent.enabled && !qbittorrent.ok) {
      warnings.push(`qBittorrent 不可达：${qbittorrent.error || '连接失败'}`);
    }

    return {
      status: !database.ok || warnings.length > 0 ? 'degraded' : 'ok',
      uptimeSec: Math.floor(process.uptime()),
      nodeVersion: process.version,
      env: appConfig.nodeEnv,
      timestamp: new Date().toISOString(),
      warnings,
      database,
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        systemTotalBytes,
        systemFreeBytes,
        systemUsedPct,
      },
      disk,
      directories,
      services: {
        ai,
        qbittorrent,
      },
      runtime,
    };
  }

  async checkDatabase(): Promise<DbCheckResult> {
    const start = Date.now();
    try {
      await this.connection.query('SELECT 1');
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async inspectDisk(targetPath: string): Promise<DiskHealthView> {
    const statfsFn = (fsPromises as unknown as { statfs?: StatFsFn }).statfs;
    if (typeof statfsFn !== 'function') {
      return {
        path: targetPath,
        totalBytes: 0,
        freeBytes: 0,
        usedBytes: 0,
        usedPct: 0,
        warning: false,
        warnThresholdPct: DISK_WARN_THRESHOLD_PCT,
        error: '当前 Node 版本不支持 fs.statfs',
      };
    }
    try {
      const st = await statfsFn(targetPath);
      const totalBytes = Number(st.blocks) * Number(st.bsize);
      const freeBytes = Number(st.bavail) * Number(st.bsize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPct =
        totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
      return {
        path: targetPath,
        totalBytes,
        freeBytes,
        usedBytes,
        usedPct,
        warning: usedPct >= DISK_WARN_THRESHOLD_PCT,
        warnThresholdPct: DISK_WARN_THRESHOLD_PCT,
      };
    } catch (err) {
      return {
        path: targetPath,
        totalBytes: 0,
        freeBytes: 0,
        usedBytes: 0,
        usedPct: 0,
        warning: false,
        warnThresholdPct: DISK_WARN_THRESHOLD_PCT,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async measureDirectory(
    key: string,
    label: string,
    dirPath: string,
  ): Promise<DirUsageView> {
    if (!dirPath || !existsSync(dirPath)) {
      return {
        key,
        label,
        path: dirPath || '',
        exists: false,
        bytes: 0,
        files: 0,
      };
    }

    let bytes = 0;
    let files = 0;
    let truncated = false;
    const stack: string[] = [dirPath];

    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      let entries;
      try {
        entries = await fsPromises.readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (files >= MAX_SCAN_FILES) {
          truncated = true;
          break;
        }
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          files += 1;
          try {
            const st = await fsPromises.stat(full);
            bytes += st.size;
          } catch {
            /* 并发删除或无权限时跳过 */
          }
        }
      }
      if (truncated) break;
    }

    return {
      key,
      label,
      path: dirPath,
      exists: true,
      bytes,
      files,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  private async probeAiService(): Promise<
    ServiceProbeView & { configured: boolean }
  > {
    const configured = Boolean(aiConfig.serviceUrl && aiConfig.internalToken);
    if (!aiConfig.enabled || !configured) {
      return { enabled: aiConfig.enabled, configured, ok: false };
    }
    const start = Date.now();
    try {
      const res = await axios.post(
        `${aiConfig.serviceUrl}/internal/ai/ping`,
        {},
        {
          headers: { 'X-Internal-Token': aiConfig.internalToken },
          timeout: PROBE_TIMEOUT_MS,
          validateStatus: () => true,
        },
      );
      const ok = res.status >= 200 && res.status < 300;
      return {
        enabled: true,
        configured: true,
        ok,
        latencyMs: Date.now() - start,
        ...(ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        enabled: true,
        configured: true,
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async probeQbittorrent(): Promise<ServiceProbeView> {
    if (!qbittorrentConfig.enabled) {
      return { enabled: false, ok: false };
    }
    const start = Date.now();
    try {
      const res = await axios.get<string>(
        `${qbittorrentConfig.baseUrl}/api/v2/app/version`,
        {
          timeout: PROBE_TIMEOUT_MS,
          validateStatus: () => true,
        },
      );
      // 未登录时 qB 返回 403，说明服务在线；200 时附带版本号
      const ok = res.status === 200 || res.status === 403;
      return {
        enabled: true,
        ok,
        latencyMs: Date.now() - start,
        ...(res.status === 200 && typeof res.data === 'string'
          ? { version: res.data.trim() }
          : {}),
        ...(ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        enabled: true,
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async queryRuntimeStats(): Promise<{
    publicRooms: number;
    onlineUsers: number;
  }> {
    try {
      const [roomRows, memberRows] = await Promise.all([
        this.connection.query(
          "SELECT COUNT(*) AS cnt FROM `group` WHERE anime_id > 0 AND is_public = 1 AND season_id IS NOT NULL AND season_id != ''",
        ),
        this.connection.query(
          'SELECT COUNT(DISTINCT user_id) AS cnt FROM group_user_map',
        ),
      ]);
      return {
        publicRooms: Number(roomRows?.[0]?.cnt || 0),
        onlineUsers: Number(memberRows?.[0]?.cnt || 0),
      };
    } catch {
      return { publicRooms: 0, onlineUsers: 0 };
    }
  }
}
