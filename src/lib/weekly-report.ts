// 周报自动生成与自然周区间计算：周日 20:00 后或周一全天在后台同步结束后自动生成本周/上周周报并落库。
import { createSummaryStream } from "./agent";
import { getWeeklyReportByStart, queryTrainingHistoryDetailed, saveWeeklyReport, queryGoogleDailyMetricsRange } from "./db";
import { shiftDate } from "./load-context";
import { resolveLlmConfig } from "./llm";

const DEFAULT_TIMEZONE = "Asia/Shanghai";

function getZonedParts(now: Date, timeZone: string): { datestr: string; weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const datestr = `${get("year")}-${get("month")}-${get("day")}`;
  const weekdayMap: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  const weekday = weekdayMap[get("weekday")] ?? 1;
  const rawHour = Number(get("hour"));
  const hour = rawHour === 24 ? 0 : rawHour;
  return { datestr, weekday, hour };
}

/** 给定 YYYY-MM-DD，返回所在自然周（周一 ~ 周日）。 */
export function getWeekRangeForDate(datestr: string): { weekStart: string; weekEnd: string } {
  const d = new Date(`${datestr}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun, 1=Mon, ...
  const offsetToMon = day === 0 ? -6 : 1 - day;
  const weekStart = shiftDate(datestr, offsetToMon);
  const weekEnd = shiftDate(weekStart, 6);
  return { weekStart, weekEnd };
}

/**
 * 判断当前是否处于周报自动生成窗口（按北京时间）：
 * - 周日 20:00 及之后：生成本周（周一 ~ 周日）
 * - 周一全天：补生成刚结束的上一周（上周一 ~ 上周日）
 * - 其余时间：返回 null
 */
export function getAutoWeeklyReportRange(
  now: Date = new Date(),
  timeZone: string = DEFAULT_TIMEZONE
): { weekStart: string; weekEnd: string } | null {
  const { datestr, weekday, hour } = getZonedParts(now, timeZone);
  if (weekday === 7 && hour >= 20) {
    return getWeekRangeForDate(datestr);
  }
  if (weekday === 1) {
    return getWeekRangeForDate(shiftDate(datestr, -1));
  }
  return null;
}

let _running: Promise<void> | null = null;

export function maybeAutoGenerateWeeklySummary(): Promise<void> {
  if (_running) return _running;
  _running = runAutoWeeklySummary().finally(() => {
    _running = null;
  });
  return _running;
}

async function runAutoWeeklySummary(): Promise<void> {
  const range = getAutoWeeklyReportRange();
  if (!range) return;
  if (getWeeklyReportByStart(range.weekStart)) return;
  const cfg = resolveLlmConfig();
  if (!cfg.apiKey) return;

  // 检查目标周内是否有训练记录或至少 3 天设备指标，避免完全无数据时生成空洞周报。
  const weekLogs = queryTrainingHistoryDetailed(14).filter(
    (l) => String(l.date) >= range.weekStart && String(l.date) <= range.weekEnd
  );
  const weekMetrics = (queryGoogleDailyMetricsRange(14) as { date?: string }[]).filter(
    (m) => String(m.date ?? "") >= range.weekStart && String(m.date ?? "") <= range.weekEnd
  );
  if (weekLogs.length === 0 && weekMetrics.length < 3) return;

  try {
    const stream = await createSummaryStream();
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    const clean = text.trim();
    if (!clean || clean.includes("[生成失败")) return;
    saveWeeklyReport(range.weekStart, range.weekEnd, clean);
  } catch (err) {
    console.warn("[weekly-report] auto generation failed:", err instanceof Error ? err.message : err);
  }
}
