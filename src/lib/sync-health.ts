// 同步健康检查（纯评估函数 + 服务端读取）：将 Google Health / 训记的静默断联前移到总览首屏。
import { getGoogleTokens, getLastSuccessfulSyncAt, getLastSyncLog, getXunjiFetchInfo } from "./db";
import { isGoogleConfigured } from "./google/config";
import { isXunjiConfigured } from "./xunji";

export interface SyncAlert {
  id: string;
  tone: "err" | "warn";
  title: string;
  detail: string;
}

export interface SyncHealthInput {
  now?: Date;
  googleConfigured: boolean;
  googleConnected: boolean;
  lastGoogleStatus?: string | null;
  lastGoogleMessage?: string | null;
  lastGoogleSuccessAt?: string | null;
  xunjiConfigured: boolean;
  lastXunjiFetchedAt?: string | null;
}

const HOUR_MS = 60 * 60 * 1000;

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.includes("T") ? raw : raw.replace(" ", "T");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function evaluateSyncHealth(inp: SyncHealthInput): SyncAlert[] {
  const alerts: SyncAlert[] = [];
  const nowMs = (inp.now ?? new Date()).getTime();

  if (inp.googleConfigured) {
    if (!inp.googleConnected) {
      alerts.push({
        id: "google_disconnected",
        tone: "err",
        title: "Google Health 未连接",
        detail: "身体指标无法自动同步，请前往数据同步页重新完成 OAuth 授权。",
      });
    } else if (inp.lastGoogleStatus === "error") {
      const lastOkMs = parseTimestampMs(inp.lastGoogleSuccessAt);
      const stale24h = lastOkMs === null || nowMs - lastOkMs > 24 * HOUR_MS;
      if (stale24h) {
        const msg = inp.lastGoogleMessage ?? "";
        const hint = /fetch failed/i.test(msg)
          ? "请检查开发机反向隧道是否在线，或到同步页重试。"
          : /401|invalid_grant|expired|revoked/i.test(msg)
            ? "OAuth 授权可能已过期，请到同步页重新连接。"
            : "请到数据同步页查看报错并重试。";
        alerts.push({
          id: "google_sync_error",
          tone: "err",
          title: "Google Health 同步异常（已超 24 小时未更新）",
          detail: hint,
        });
      }
    }
  }

  if (inp.xunjiConfigured) {
    const lastXunjiMs = parseTimestampMs(inp.lastXunjiFetchedAt);
    if (lastXunjiMs === null || nowMs - lastXunjiMs > 26 * HOUR_MS) {
      alerts.push({
        id: "xunji_stale",
        tone: "warn",
        title: "训记超过 24 小时未同步",
        detail: "最近拉取时间已滞后，建议前往数据同步页手动触发一次同步。",
      });
    }
  }

  return alerts;
}

export function getSyncHealth(): SyncAlert[] {
  const lastLog = getLastSyncLog();
  const xunji = getXunjiFetchInfo();
  return evaluateSyncHealth({
    googleConfigured: isGoogleConfigured(),
    googleConnected: Boolean(getGoogleTokens()),
    lastGoogleStatus: typeof lastLog?.status === "string" ? lastLog.status : null,
    lastGoogleMessage: typeof lastLog?.message === "string" ? lastLog.message : null,
    lastGoogleSuccessAt: getLastSuccessfulSyncAt(),
    xunjiConfigured: isXunjiConfigured(),
    lastXunjiFetchedAt: xunji.latest?.fetched_at ?? null,
  });
}
