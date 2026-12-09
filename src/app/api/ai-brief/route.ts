import { getActiveCoachNotes, queryMuscleRecovery } from "@/lib/db";
import { loadDailyContext } from "@/lib/daily-context";
import { buildNextSessionAdvice, type MuscleRecoveryRow } from "@/lib/next-session";

export async function GET() {
  const ctx = loadDailyContext({ hr: "summary" });
  const muscleRecovery = queryMuscleRecovery() as MuscleRecoveryRow[];
  const nextSession = buildNextSessionAdvice({
    trainingLogs: ctx.trainingLogs,
    muscleRecovery,
    readiness: ctx.readiness,
    recoveryScore: ctx.recoveryScore,
    trainingStatus: ctx.trainingStatus,
    loadContext: ctx.loadContext,
    today: ctx.today,
  });
  const notes = getActiveCoachNotes();

  const f = ctx.recoveryFeatures;
  const s = ctx.recoveryScore;
  const st = ctx.trainingStatus;
  const lt = ctx.longTerm;

  const lines: string[] = [];
  lines.push(`# Body Watcher 身体与训练简报 (${ctx.today})`);
  lines.push("");
  lines.push("## 1. 今日结论");
  lines.push(`- 结论：**${ctx.readiness.headline}**（${ctx.readiness.detail}）`);
  if (ctx.readiness.recoveryPart) lines.push(`- 恢复依据：${ctx.readiness.recoveryPart}`);
  if (ctx.readiness.loadPart) lines.push(`- 负荷依据：${ctx.readiness.loadPart}`);
  if (s.flags.length > 0) lines.push(`- 异常旗标：${s.flags.join("；")}`);
  if (ctx.loadContext.phase === "return") lines.push(`- 回归期：${ctx.loadContext.note}`);

  lines.push("");
  lines.push("## 2. 恢复与长期基线");
  lines.push(
    `- 恢复分：${s.score ?? "—"}/100（${s.zone ?? "—"}）｜HRV ${f.hrv.value ?? "—"} ms（30天基线 ${f.hrv.baselineMean ?? "—"}）｜静息心率 ${f.restingHr.value ?? "—"} bpm（30天基线 ${f.restingHr.baselineMean ?? "—"}）`
  );
  if (lt) {
    lines.push(
      `- 90天 RHR 基线：最佳30天均值 ${lt.rhr.best30dMean ?? "—"} bpm vs 近30天 ${lt.rhr.recent30dMean ?? "—"} bpm（漂移 ${lt.rhr.driftBpm !== null ? `${lt.rhr.driftBpm >= 0 ? "+" : ""}${lt.rhr.driftBpm}` : "—"} bpm${lt.rhr.drifting ? "，⚠上漂" : ""}）`
    );
    lines.push(
      `- 步数趋势：近14天日均 ${lt.steps.recent14dMean ?? "—"} 步 vs 90天最佳 ${lt.steps.best30dMean ?? "—"} 步（${lt.steps.dropPct !== null ? `${lt.steps.dropPct >= 0 ? "+" : ""}${lt.steps.dropPct}%` : "—"}）`
    );
    lines.push(
      `- 昨晚睡眠：睡着 ${f.sleep.lastNight.asleepMinutes ?? "—"} 分钟（深睡 ${f.sleep.lastNight.deepMinutes ?? "—"}m / REM ${f.sleep.lastNight.remMinutes ?? "—"}m / 清醒 ${f.sleep.lastNight.awakeMinutes ?? "—"}m）｜近5晚碎片化 ${lt.sleepQuality.fragmentedNights5d} 晚（平均入睡 ${lt.sleepQuality.avgBedtime5d ?? "—"}）`
    );
  }

  lines.push("");
  lines.push("## 3. 负荷状态（截至昨天 " + st.asOf + "）");
  lines.push(
    `- ACWR：${st.acwr.value?.toFixed(2) ?? "—"}（急性 ${st.acwr.acute ?? "—"} / 慢性 ${st.acwr.chronic ?? "—"}，${st.acwr.zone ?? "—"}）｜Form：${st.form.value ?? "—"}（体能 ${st.form.fitness ?? "—"} − 疲劳 ${st.form.fatigue ?? "—"}）｜周负荷 ${st.weekly.load7d} AU｜单调性 ${st.weekly.monotony ?? "—"}`
  );
  if (st.hr?.acwr.value != null) {
    lines.push(`- 手环心率对照 ACWR：${st.hr.acwr.value.toFixed(2)}（近7天心率负荷 ${st.hr.load7d} AU）`);
  }

  if (muscleRecovery.length > 0) {
    lines.push("");
    lines.push("## 4. 肌群恢复");
    lines.push(
      muscleRecovery
        .map((m) => `- ${m.muscle_group}：${m.days_since} 天前（${m.last_trained}），近7天容量 ${Math.round(m.total_volume_7d ?? 0)} kg`)
        .join("\n")
    );
  }

  if (nextSession) {
    lines.push("");
    lines.push(`## 5. 下次课参考（建议轮换：${nextSession.recommendedSplit}）`);
    for (const sp of nextSession.splits.slice(0, 3)) {
      const liftStr = sp.lifts
        .map((l) => `${l.name} ${l.topWeight !== null ? `${l.topWeight}kg ` : ""}${l.repsSummary}${l.rpeSummary ? `(${l.rpeSummary})` : ""}`)
        .join("；");
      lines.push(`- ${sp.split}（上次 ${sp.lastDate}）：${liftStr}`);
    }
  }

  if (notes.length > 0) {
    lines.push("");
    lines.push("## 6. 教练长期笔记");
    for (const n of notes) {
      lines.push(`- ${n.pinned ? "[硬约束] " : ""}${n.content}`);
    }
  }

  lines.push("");
  lines.push("## 7. 近 14 天身体明细");
  lines.push("| 日期 | HRV(ms) | RHR(bpm) | 呼吸 | 体温偏差 | 睡着(h) | 深睡(m) | 清醒(m) | 步数 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of ctx.googleRows.slice(-14)) {
    const asleepH =
      r.sleep_in_bed_minutes != null
        ? (((Number(r.sleep_in_bed_minutes) - Number(r.sleep_awake_minutes ?? 0)) / 60)).toFixed(1)
        : "—";
    const tempDev =
      r.temp_night_c != null && r.temp_baseline_c != null
        ? `${Number(r.temp_night_c) - Number(r.temp_baseline_c) >= 0 ? "+" : ""}${(Number(r.temp_night_c) - Number(r.temp_baseline_c)).toFixed(2)}`
        : "—";
    lines.push(
      `| ${r.date} | ${r.hrv_avg_ms ?? "—"} | ${r.resting_hr ?? "—"} | ${r.respiratory_rate ?? "—"} | ${tempDev} | ${asleepH} | ${r.sleep_deep_minutes ?? "—"} | ${r.sleep_awake_minutes ?? "—"} | ${r.steps ?? "—"} |`
    );
  }

  lines.push("");
  lines.push("## 8. 近 8 次训练记录");
  for (const log of ctx.trainingLogs.slice(0, 8)) {
    const title = String(log.title ?? "").trim() || "训练";
    const exMap = new Map<string, string[]>();
    for (const ex of log.exercises ?? []) {
      const name = String(ex.exercise_name ?? "").trim();
      if (!name) continue;
      const arr = exMap.get(name) ?? [];
      const w = ex.weight != null ? `${ex.weight}kg` : "自重";
      const rp = ex.rpe != null ? `@${ex.rpe}` : "";
      arr.push(`${w}×${ex.reps ?? "?"}${rp}`);
      exMap.set(name, arr);
    }
    const detail = [...exMap.entries()].map(([k, v]) => `${k}[${v.join(",")}]`).join("；");
    lines.push(`- ${log.date}「${title}」${log.duration ?? 0}分钟 容量${Math.round(Number(log.total_volume ?? 0))}kg：${detail}`);
  }

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "no-cache",
    },
  });
}
