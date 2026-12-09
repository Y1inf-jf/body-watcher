// 长期趋势与防基线漂移（纯函数）：补足 30 天滚动基线在 2-3 个月慢性疲劳下“跟着上漂”的盲区，
// 同时捕捉日常步数/NEAT 下滑与近期睡眠碎片化信号。
import type { GoogleMetricRow } from "./recovery";

export interface LongTermTrends {
  rhr: {
    best30dMean: number | null;
    recent30dMean: number | null;
    latest: number | null;
    driftBpm: number | null; // recent30dMean - best30dMean
    vsBestBpm: number | null; // latest - best30dMean
    sampleDays: number;
    drifting: boolean;
  };
  steps: {
    best30dMean: number | null;
    recent14dMean: number | null;
    dropPct: number | null; // (recent14dMean - best30dMean) / best30dMean * 100
    sampleDays: number;
    declining: boolean;
  };
  sleepQuality: {
    recent5dMaxAwake: number | null;
    fragmentedNights5d: number;
    lastNightAwake: number | null;
    avgBedtime5d: string | null;
    lateBedtime: boolean;
    fragmented: boolean;
  };
}

const MIN_LONG_SAMPLES = 45;
const WINDOW_DAYS = 30;
const MIN_WINDOW_SAMPLES = 20;

function round1(n: number | null): number | null {
  return n === null ? null : Math.round(n * 10) / 10;
}

function mean(arr: number[]): number | null {
  if (arr.length === 0) return null;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function parseBedtimeHour(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  const hr = hh + mm / 60;
  return hr < 12 ? hr + 24 : hr;
}

function formatBedtimeHour(hr: number): string {
  const totalMin = Math.round(hr * 60) % (24 * 60);
  const hh = Math.floor(totalMin / 60);
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function computeLongTermTrends(
  longRowsAsc: GoogleMetricRow[],
  today: string
): LongTermTrends {
  // 1. 静息心率 90 天慢性漂移
  const rhrVals = longRowsAsc
    .map((r) => (r.resting_hr == null ? null : Number(r.resting_hr)))
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);

  let best30dRhr: number | null = null;
  let recent30dRhr: number | null = null;
  let latestRhr: number | null = null;
  let driftBpm: number | null = null;
  let vsBestBpm: number | null = null;
  let rhrDrifting = false;

  if (rhrVals.length >= MIN_LONG_SAMPLES) {
    for (let i = WINDOW_DAYS - 1; i < rhrVals.length; i++) {
      const win = rhrVals.slice(i - WINDOW_DAYS + 1, i + 1);
      if (win.length < MIN_WINDOW_SAMPLES) continue;
      const m = mean(win)!;
      if (best30dRhr === null || m < best30dRhr) best30dRhr = m;
    }
    recent30dRhr = mean(rhrVals.slice(-WINDOW_DAYS));
    latestRhr = rhrVals[rhrVals.length - 1];
    if (best30dRhr !== null && recent30dRhr !== null) {
      driftBpm = round1(recent30dRhr - best30dRhr);
      vsBestBpm = round1(latestRhr - best30dRhr);
      rhrDrifting = driftBpm !== null && vsBestBpm !== null && driftBpm >= 2.5 && vsBestBpm >= 1.5;
    }
  }

  // 2. 日常步数 / NEAT 趋势（排除今天未走完的数据）
  const stepVals = longRowsAsc
    .filter((r) => r.date < today && r.steps != null && Number(r.steps) > 0)
    .map((r) => Number(r.steps));

  let best30dSteps: number | null = null;
  let recent14dSteps: number | null = null;
  let dropPct: number | null = null;
  let stepsDeclining = false;

  if (stepVals.length >= MIN_LONG_SAMPLES) {
    let bestRaw: number | null = null;
    for (let i = WINDOW_DAYS - 1; i < stepVals.length; i++) {
      const win = stepVals.slice(i - WINDOW_DAYS + 1, i + 1);
      if (win.length < MIN_WINDOW_SAMPLES) continue;
      const m = mean(win)!;
      if (bestRaw === null || m > bestRaw) bestRaw = m;
    }
    const recentRaw = mean(stepVals.slice(-14));
    if (bestRaw !== null && recentRaw !== null && bestRaw > 0) {
      best30dSteps = Math.round(bestRaw);
      recent14dSteps = Math.round(recentRaw);
      dropPct = Math.round(((recentRaw - bestRaw) / bestRaw) * 100);
      stepsDeclining = best30dSteps >= 3000 && dropPct <= -25 && recent14dSteps < 5500;
    }
  } else if (stepVals.length >= 14) {
    const recentRaw = mean(stepVals.slice(-14));
    if (recentRaw !== null) recent14dSteps = Math.round(recentRaw);
  }

  // 3. 近期睡眠碎片化与入睡时间（最近 5 个有睡眠数据的夜晚）
  const sleepRows = longRowsAsc
    .filter((r) => r.sleep_in_bed_minutes != null && Number(r.sleep_in_bed_minutes) > 0)
    .slice(-5);

  const awakeList = sleepRows
    .map((r) => (r.sleep_awake_minutes != null ? Number(r.sleep_awake_minutes) : null))
    .filter((v): v is number => v !== null);
  const recent5dMaxAwake = awakeList.length > 0 ? Math.max(...awakeList) : null;
  const lastNightAwake =
    sleepRows.length > 0 && sleepRows[sleepRows.length - 1].sleep_awake_minutes != null
      ? Number(sleepRows[sleepRows.length - 1].sleep_awake_minutes)
      : null;

  let fragmentedNights5d = 0;
  for (const r of sleepRows) {
    const awake = r.sleep_awake_minutes != null ? Number(r.sleep_awake_minutes) : 0;
    const deep = r.sleep_deep_minutes != null ? Number(r.sleep_deep_minutes) : null;
    if (awake >= 35 || (deep !== null && deep < 65)) {
      fragmentedNights5d += 1;
    }
  }

  const bedHours = sleepRows
    .map((r) => parseBedtimeHour(r.sleep_bedtime))
    .filter((v): v is number => v !== null);
  const avgBedHr = mean(bedHours);
  const avgBedtime5d = avgBedHr !== null ? formatBedtimeHour(avgBedHr) : null;
  const lateBedtime = avgBedHr !== null && avgBedHr >= 23.75;
  const fragmented = fragmentedNights5d >= 2 || (lastNightAwake !== null && lastNightAwake >= 45);

  return {
    rhr: {
      best30dMean: round1(best30dRhr),
      recent30dMean: round1(recent30dRhr),
      latest: round1(latestRhr),
      driftBpm,
      vsBestBpm,
      sampleDays: rhrVals.length,
      drifting: rhrDrifting,
    },
    steps: {
      best30dMean: best30dSteps,
      recent14dMean: recent14dSteps,
      dropPct,
      sampleDays: stepVals.length,
      declining: stepsDeclining,
    },
    sleepQuality: {
      recent5dMaxAwake,
      fragmentedNights5d,
      lastNightAwake,
      avgBedtime5d,
      lateBedtime,
      fragmented,
    },
  };
}
