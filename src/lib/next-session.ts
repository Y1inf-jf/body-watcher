// 下次课微调建议引擎（纯函数）：基于你历史分化实绩（推/拉/蹲等）× 今日恢复与负荷，
// 直接给出具体动作的加减量建议，以及一键带入 AI 教练追问的提示词。
import type { LoadContext } from "./load-context";
import type { Readiness } from "./readiness";
import type { RecoveryScore, TrainingLogRow } from "./recovery";
import type { TrainingStatus } from "./training-status";

export interface LiftSnapshot {
  name: string;
  muscleGroup: string;
  sets: number;
  repsSummary: string;
  topWeight: number | null;
  rpeSummary: string | null;
}

export interface SplitPreview {
  split: string;
  lastDate: string;
  daysSince: number;
  duration: number | null;
  volume: number | null;
  primaryMuscle: string | null;
  muscleDaysSince: number | null;
  lifts: LiftSnapshot[];
  tips: string[];
  coachPrompt: string;
}

export interface NextSessionAdvice {
  recommendedSplit: string;
  splits: SplitPreview[];
}

export interface MuscleRecoveryRow {
  muscle_group: string;
  last_trained: string;
  days_since: number;
  total_volume_7d: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 60;
const MAX_SPLITS = 4;
const MAX_LIFTS = 5;

function diffDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / DAY_MS));
}

function fmtRpeRange(rpes: number[]): string | null {
  if (rpes.length === 0) return null;
  const min = Math.min(...rpes);
  const max = Math.max(...rpes);
  const f = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  return min === max ? `RPE ${f(min)}` : `RPE ${f(min)}-${f(max)}`;
}

function summarizeLogLifts(log: TrainingLogRow): {
  lifts: LiftSnapshot[];
  primaryMuscle: string | null;
  maxRpe: number | null;
} {
  const exercises = log.exercises ?? [];
  const byName = new Map<
    string,
    { muscleGroup: string; repsList: number[]; weights: number[]; rpes: number[]; sets: number }
  >();
  const muscleCounts = new Map<string, number>();

  for (const ex of exercises) {
    const name = String(ex.exercise_name ?? "").trim();
    if (!name) continue;
    const muscleGroup = String(ex.muscle_group ?? "其他").trim() || "其他";
    const setCount = Math.max(1, Number(ex.sets ?? 1) || 1);
    muscleCounts.set(muscleGroup, (muscleCounts.get(muscleGroup) ?? 0) + setCount);

    let entry = byName.get(name);
    if (!entry) {
      entry = { muscleGroup, repsList: [], weights: [], rpes: [], sets: 0 };
      byName.set(name, entry);
    }
    entry.sets += setCount;
    if (ex.reps != null && Number.isFinite(Number(ex.reps)) && Number(ex.reps) > 0) {
      entry.repsList.push(Number(ex.reps));
    }
    if (ex.weight != null && Number.isFinite(Number(ex.weight)) && Number(ex.weight) > 0) {
      entry.weights.push(Number(ex.weight));
    }
    if (ex.rpe != null && Number.isFinite(Number(ex.rpe)) && Number(ex.rpe) > 0) {
      entry.rpes.push(Number(ex.rpe));
    }
  }

  let primaryMuscle: string | null = null;
  let bestCount = -1;
  for (const [m, cnt] of muscleCounts) {
    if (m !== "其他" && m !== "核心" && cnt > bestCount) {
      bestCount = cnt;
      primaryMuscle = m;
    }
  }
  if (!primaryMuscle && muscleCounts.size > 0) {
    primaryMuscle = [...muscleCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  }

  const allRpes: number[] = [];
  const lifts: LiftSnapshot[] = [];
  for (const [name, e] of byName) {
    for (const r of e.rpes) allRpes.push(r);
    const topWeight = e.weights.length > 0 ? Math.max(...e.weights) : null;
    const repsSummary =
      e.repsList.length > 0
        ? e.repsList.slice(0, 6).join("/") + (e.repsList.length > 6 ? "…" : "")
        : `${e.sets} 组`;
    lifts.push({
      name,
      muscleGroup: e.muscleGroup,
      sets: e.sets,
      repsSummary,
      topWeight,
      rpeSummary: fmtRpeRange(e.rpes),
    });
  }

  const maxRpe = allRpes.length > 0 ? Math.max(...allRpes) : null;
  return { lifts: lifts.slice(0, MAX_LIFTS), primaryMuscle, maxRpe };
}

function buildTips(opts: {
  split: string;
  daysSince: number;
  muscleDaysSince: number | null;
  lifts: LiftSnapshot[];
  maxRpe: number | null;
  readiness: Readiness;
  loadContext: LoadContext;
}): string[] {
  const tips: string[] = [];
  const mainLift = opts.lifts.find((l) => l.topWeight !== null) ?? opts.lifts[0];
  const mainLabel = mainLift
    ? `${mainLift.name}${mainLift.topWeight !== null ? `（上次 ${mainLift.topWeight}kg × ${mainLift.repsSummary}）` : ""}`
    : `${opts.split} 主项`;

  if (opts.readiness.level === "rest") {
    tips.push("今日结论为休息/恢复：不建议上大重量或力竭，优先睡眠与轻度拉伸散步。");
    if (mainLift) tips.push(`若仍活动，${mainLift.name} 仅做 2 组热身激活即可，保留体力给恢复后。`);
  } else if (opts.readiness.level === "downgrade") {
    tips.push(`今日建议主动降档：主项 ${mainLabel} 维持或降重 5–10%，控制 RPE ≤ 7.5。`);
    tips.push("辅助动作比上次少做 1–2 组，组间不硬顶力竭，避免继续堆疲劳。");
  } else if (opts.readiness.level === "go_hard") {
    if (opts.maxRpe !== null && opts.maxRpe >= 9) {
      tips.push(`今日状态在线，但上次主项峰值已达 RPE ${opts.maxRpe}：保持当前重量，先补齐每组次数或留 1 次余力。`);
    } else if (mainLift && mainLift.topWeight !== null) {
      const step = mainLift.topWeight >= 40 ? 2.5 : 2;
      tips.push(`恢复与负荷空间均充足：${mainLabel} 可尝试 +${step}kg 或在同重量下多推/拉 1 次。`);
    } else {
      tips.push(`恢复与负荷空间充足：${mainLabel} 可在稳定动作下小幅加组或提升 RPE 至 8–8.5。`);
    }
    tips.push("辅助动作按常规组数完成即可，主项冲完后注意组间休息质量。");
  } else {
    // normal 或 unknown
    tips.push(`按常规节奏推进：${mainLabel} 沿用上次重量，力争比上次多 1 次稳态完成（RPE 控在 7.5–8.5）。`);
    if (opts.daysSince >= 10) {
      tips.push(`距上次「${opts.split}」已 ${opts.daysSince} 天，前 2 组充分热身找回动作轨迹，最后一组再发力。`);
    } else {
      tips.push("辅助动作维持同容量，把主项技术与节奏打稳即可。");
    }
  }

  if (opts.muscleDaysSince !== null && opts.muscleDaysSince <= 1 && opts.readiness.level !== "rest") {
    tips.push(`提示：该分化主肌群 ${opts.muscleDaysSince === 0 ? "今天" : "昨天"} 刚受刺激，若酸痛明显可顺延 1 天。`);
  }
  if (opts.loadContext.phase === "return" && opts.loadContext.weekCap !== null) {
    tips.push(
      `回归期第 ${Math.max(1, opts.loadContext.week)} 周：本周剩余负荷额度需控制，${opts.loadContext.note}`
    );
  }
  return tips.slice(0, 3);
}

function buildCoachPrompt(opts: {
  split: string;
  lastDate: string;
  daysSince: number;
  lifts: LiftSnapshot[];
  recoveryScore: RecoveryScore;
  trainingStatus: TrainingStatus;
  readiness: Readiness;
}): string {
  const scoreTxt = opts.recoveryScore.score !== null ? `${opts.recoveryScore.score}/100` : "未知";
  const acwrTxt = opts.trainingStatus.acwr.value !== null ? opts.trainingStatus.acwr.value.toFixed(2) : "未知";
  const liftLine = opts.lifts
    .map(
      (l) =>
        `${l.name} ${l.topWeight !== null ? `${l.topWeight}kg ` : ""}(${l.repsSummary}${l.rpeSummary ? `, ${l.rpeSummary}` : ""})`
    )
    .join("；");
  return `我准备下一次练「${opts.split}」分化（上次是 ${opts.lastDate}，距今 ${opts.daysSince} 天）。今日恢复分 ${scoreTxt}、ACWR ${acwrTxt}、系统结论「${opts.readiness.headline}」。上次该分化实绩：${liftLine}。请结合我今天身体状态，帮我微调这节「${opts.split}」各动作的重量、组数和 RPE 目标。`;
}

export function buildNextSessionAdvice(inp: {
  trainingLogs: TrainingLogRow[];
  muscleRecovery: MuscleRecoveryRow[];
  readiness: Readiness;
  recoveryScore: RecoveryScore;
  trainingStatus: TrainingStatus;
  loadContext: LoadContext;
  today: string;
}): NextSessionAdvice | null {
  const muscleMap = new Map<string, MuscleRecoveryRow>();
  for (const m of inp.muscleRecovery) muscleMap.set(m.muscle_group, m);

  const seenSplits = new Set<string>();
  const previews: SplitPreview[] = [];

  for (const log of inp.trainingLogs) {
    const date = String(log.date ?? "");
    if (!date) continue;
    const daysSince = diffDays(date, inp.today);
    if (daysSince > LOOKBACK_DAYS) break;
    const exercises = log.exercises ?? [];
    if (exercises.length === 0) continue;

    const { lifts, primaryMuscle, maxRpe } = summarizeLogLifts(log);
    if (lifts.length === 0) continue;

    const split = String(log.title ?? "").trim() || primaryMuscle || "综合训练";
    if (seenSplits.has(split)) continue;
    seenSplits.add(split);

    const muscleInfo = primaryMuscle ? muscleMap.get(primaryMuscle) : undefined;
    const muscleDaysSince = muscleInfo ? muscleInfo.days_since : daysSince;

    previews.push({
      split,
      lastDate: date,
      daysSince,
      duration: log.duration != null ? Number(log.duration) : null,
      volume: log.total_volume != null ? Math.round(Number(log.total_volume)) : null,
      primaryMuscle,
      muscleDaysSince,
      lifts,
      tips: buildTips({
        split,
        daysSince,
        muscleDaysSince,
        lifts,
        maxRpe,
        readiness: inp.readiness,
        loadContext: inp.loadContext,
      }),
      coachPrompt: buildCoachPrompt({
        split,
        lastDate: date,
        daysSince,
        lifts,
        recoveryScore: inp.recoveryScore,
        trainingStatus: inp.trainingStatus,
        readiness: inp.readiness,
      }),
    });

    if (previews.length >= MAX_SPLITS) break;
  }

  if (previews.length === 0) return null;

  // 优先选主肌群恢复 >= 2 天且非今昨刚练的分化，并按距今最久轮换。
  const sorted = [...previews].sort((a, b) => {
    const aReady = (a.muscleDaysSince ?? a.daysSince) >= 2 && a.daysSince >= 2 ? 1 : 0;
    const bReady = (b.muscleDaysSince ?? b.daysSince) >= 2 && b.daysSince >= 2 ? 1 : 0;
    if (aReady !== bReady) return bReady - aReady;
    return b.daysSince - a.daysSince;
  });

  return {
    recommendedSplit: sorted[0].split,
    splits: previews,
  };
}
