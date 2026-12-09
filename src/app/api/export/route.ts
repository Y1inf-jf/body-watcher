import { NextRequest } from "next/server";
import { exportAllTraining, exportAllGoogleMetrics, getActiveCoachNotes } from "@/lib/db";
import { loadDailyContext } from "@/lib/daily-context";

function escCsv(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  // 防公式注入:以 = + - @ 开头的单元格在 Excel 中会被当公式执行,前缀单引号按文本处理。
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

const HEALTH_COLS = [
  "date",
  "hrv_avg_ms",
  "hrv_rmssd_deep_ms",
  "hrv_nonrem_hr",
  "hrv_entropy",
  "resting_hr",
  "respiratory_rate",
  "spo2_avg",
  "temp_night_c",
  "temp_baseline_c",
  "temp_stddev_30d_c",
  "weight_kg",
  "steps",
  "exercise_count",
  "exercise_minutes",
  "sleep_in_bed_minutes",
  "sleep_deep_minutes",
  "sleep_rem_minutes",
  "sleep_light_minutes",
  "sleep_awake_minutes",
  "sleep_bedtime",
  "sleep_wakeup",
] as const;

function trainingCsvRows(logs: Record<string, unknown>[]): string[] {
  const out = ["id,date,title,source,duration,total_volume,rpe,notes"];
  for (const l of logs) {
    out.push(
      [l.id, l.date, l.title, l.source, l.duration, l.total_volume, l.rpe, l.notes].map(escCsv).join(",")
    );
  }
  return out;
}

function exerciseCsvRows(exercises: Record<string, unknown>[]): string[] {
  const out = ["id,training_log_id,exercise_name,muscle_group,sets,reps,weight,bodyweight,rpe"];
  for (const e of exercises) {
    out.push(
      [
        e.id,
        e.training_log_id,
        e.exercise_name,
        e.muscle_group,
        e.sets,
        e.reps,
        e.weight,
        e.bodyweight,
        e.rpe,
      ]
        .map(escCsv)
        .join(",")
    );
  }
  return out;
}

function healthCsvRows(health: Record<string, unknown>[]): string[] {
  const out = [HEALTH_COLS.join(",")];
  for (const h of health) {
    out.push(HEALTH_COLS.map((k) => escCsv(h[k])).join(","));
  }
  return out;
}

export async function GET(req: NextRequest) {
  const format = req.nextUrl.searchParams.get("format");
  const table = req.nextUrl.searchParams.get("table");

  const { logs, exercises } = exportAllTraining();
  const health = exportAllGoogleMetrics();

  if (format === "json") {
    const ctx = loadDailyContext({ hr: "summary" });
    const payload = {
      exportedAt: new Date().toISOString(),
      today: ctx.today,
      summary: {
        readiness: ctx.readiness,
        recoveryScore: ctx.recoveryScore,
        trainingStatus: {
          asOf: ctx.trainingStatus.asOf,
          acwr: ctx.trainingStatus.acwr,
          form: ctx.trainingStatus.form,
          weekly: ctx.trainingStatus.weekly,
          todayLoad: ctx.trainingStatus.todayLoad,
          hr: ctx.trainingStatus.hr ?? null,
        },
        loadContext: ctx.loadContext,
        longTerm: ctx.longTerm ?? null,
        sleepNeed: ctx.sleepNeed,
      },
      coach_notes: getActiveCoachNotes(),
      health_daily: health,
      training_logs: logs,
      training_exercises: exercises,
    };
    return new Response(JSON.stringify(payload, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": "attachment; filename=body-watcher-export.json",
      },
    });
  }

  if (table === "health" || table === "training" || table === "exercises") {
    const csvRows =
      table === "health"
        ? healthCsvRows(health)
        : table === "training"
          ? trainingCsvRows(logs)
          : exerciseCsvRows(exercises);
    return new Response(csvRows.join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename=body-watcher-${table}.csv`,
      },
    });
  }

  const lines: string[] = [
    "=== 训练记录 ===",
    ...trainingCsvRows(logs),
    "",
    "=== 训练动作 ===",
    ...exerciseCsvRows(exercises),
    "",
    "=== 健康数据(Google 同步)===",
    ...healthCsvRows(health),
  ];

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=body-watcher-export.csv",
    },
  });
}
