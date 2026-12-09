"use client";

import { useState } from "react";
import { HelpCircle } from "lucide-react";
import type { RecoveryFeatures, RecoveryScore } from "@/lib/recovery";
import type { SleepNeedResult, TrainingStatus } from "@/lib/training-status";
import { ACWR_ZONE_META, RECOVERY_ZONE_META } from "@/lib/zone-meta";
import { fmtDuration } from "./ui/format";
import ScaleBar from "./ui/ScaleBar";
import Tag from "./ui/Tag";
import { ACWR_SCALE, RECOVERY_SCALE, SLEEP_SCALE } from "./ui/scales";

// 恢复分 / ACWR zone → Tag 语义色
const ZONE_TAG = { green: "green", yellow: "amber", red: "red" } as const;
const ACWR_TAG = { under: "accent", optimal: "green", high: "amber", risk: "red" } as const;

const BIG = "mt-1 font-mono text-[40px] font-medium leading-none tabular-nums text-ink md:text-5xl";

function HelpToggle({ open, onClick, label }: { open: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`解释${label}`}
      className={`inline-grid h-5 w-5 place-items-center rounded-full transition-colors ${
        open ? "bg-surface-2 text-ink" : "text-ink-3 hover:text-ink-2"
      }`}
    >
      <HelpCircle size={13} />
    </button>
  );
}

// Hero 右栏三个关键数字:恢复分 / 负荷比 ACWR / 今晚睡眠需求,各配一条线性刻度。
// 大数字统一 text-ink,状态色只出现在 Tag 色点与刻度条上。
export default function KeyMetrics({
  recovery,
  status,
  sleepNeed,
}: {
  recovery: { features: RecoveryFeatures; score: RecoveryScore };
  status: TrainingStatus;
  sleepNeed: SleepNeedResult | null;
}) {
  const [openHelp, setOpenHelp] = useState<"recovery" | "acwr" | "sleep" | null>(null);
  const toggleHelp = (k: "recovery" | "acwr" | "sleep") =>
    setOpenHelp((cur) => (cur === k ? null : k));

  const { features, score } = recovery;
  const recZone = score.score !== null && score.zone ? RECOVERY_ZONE_META[score.zone] : null;
  const acwr = status.acwr;
  const acwrZone = acwr.zone ? ACWR_ZONE_META[acwr.zone] : null;

  const block = "py-5 md:px-6 md:first:pl-0 md:last:pr-0 lg:px-0 lg:first:pt-0";

  return (
    <div className="grid divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0 lg:grid-cols-1 lg:divide-x-0 lg:divide-y">
      {/* ① 恢复分 */}
      <div className={block}>
        <div className="flex items-center justify-between gap-3 text-xs text-ink-3">
          <span className="inline-flex items-center gap-1">
            恢复分
            <HelpToggle open={openHelp === "recovery"} onClick={() => toggleHelp("recovery")} label="恢复分" />
          </span>
          {recZone && score.zone && <Tag tone={ZONE_TAG[score.zone]}>{recZone.label}</Tag>}
        </div>
        <div className={BIG}>
          {score.score ?? "—"}
          <span className="ml-1 text-sm font-normal text-ink-3">/100</span>
        </div>
        <ScaleBar
          className="mt-4"
          {...RECOVERY_SCALE}
          value={score.score}
          label="恢复分"
          valueText={score.score !== null ? `${score.score} 分 · ${recZone?.label ?? ""}` : undefined}
        />
        <p className="mt-3 text-xs text-ink-2">{recZone?.desc ?? score.note ?? "暂无恢复分"}</p>
        {openHelp === "recovery" && (
          <p className="mt-2 rounded bg-surface px-2.5 py-2 text-xs leading-relaxed text-ink-2">
            把 HRV(40%)、静息心率(30%)与近两晚睡眠债(30%)对比你过去 30 天的个人正常水平，50 分就是平时状态。
            {score.score !== null ? `今天 ${score.score} 分，决定今天适合上多重。` : ""}
          </p>
        )}
        {features.staleDays !== null && features.staleDays > 0 && (
          <p className="mt-1 text-xs text-zone-amber">
            数据截至 {features.dataDate?.slice(5)} · {features.staleDays} 天未同步
          </p>
        )}
      </div>

      {/* ② 负荷比 ACWR */}
      <div className={block}>
        <div className="flex items-center justify-between gap-3 text-xs text-ink-3">
          <span className="inline-flex items-center gap-1">
            负荷比 ACWR
            <HelpToggle open={openHelp === "acwr"} onClick={() => toggleHelp("acwr")} label="负荷比 ACWR" />
          </span>
          {acwrZone && acwr.zone && <Tag tone={ACWR_TAG[acwr.zone]}>{acwrZone.label}</Tag>}
        </div>
        <div className={BIG}>{acwr.value !== null ? acwr.value.toFixed(2) : "—"}</div>
        <ScaleBar
          className="mt-4"
          {...ACWR_SCALE}
          value={acwr.value}
          label="负荷比 ACWR"
          valueText={acwr.value !== null ? `${acwr.value.toFixed(2)} · ${acwrZone?.label ?? ""}` : undefined}
        />
        <p className="mt-3 text-xs text-ink-2">
          {acwrZone?.desc ?? acwr.note ?? "ACWR 未知"}
          <span className="font-mono text-ink-3"> · 截至 {status.asOf.slice(5)}</span>
        </p>
        {openHelp === "acwr" && (
          <p className="mt-2 rounded bg-surface px-2.5 py-2 text-xs leading-relaxed text-ink-2">
            {acwr.value !== null && acwr.acute !== null && acwr.chronic !== null
              ? `近 7 天急性负荷 ${acwr.acute} ÷ 近 28 天慢性水平 ${acwr.chronic} = ${acwr.value.toFixed(2)}。`
              : "近期 7 天负荷 ÷ 过去 28 天身体已适应的平均水平，用来衡量加量节奏稳不稳。"}
            0.8–1.3 是最优区间，&gt;1.5 代表短期突增过猛、疲劳和受伤风险高。
          </p>
        )}
      </div>

      {/* ③ 今晚睡眠需求 */}
      <div className={block}>
        <div className="flex items-center justify-between gap-3 text-xs text-ink-3">
          <span className="inline-flex items-center gap-1">
            今晚睡眠需求
            <HelpToggle open={openHelp === "sleep"} onClick={() => toggleHelp("sleep")} label="今晚睡眠需求" />
          </span>
        </div>
        <div className={BIG}>{sleepNeed ? fmtDuration(sleepNeed.minutes) : "—"}</div>
        <ScaleBar
          className="mt-4"
          {...SLEEP_SCALE}
          reference={sleepNeed ? { at: sleepNeed.base } : undefined}
          value={sleepNeed ? sleepNeed.minutes : null}
          label="今晚睡眠需求"
          valueText={sleepNeed ? fmtDuration(sleepNeed.minutes) : undefined}
        />
        <p className="mt-3 text-xs text-ink-2">
          {sleepNeed ? sleepNote(sleepNeed) : "设目标或需 ≥7 天睡眠数据"}
        </p>
        {openHelp === "sleep" && (
          <p className="mt-2 rounded bg-surface px-2.5 py-2 text-xs leading-relaxed text-ink-2">
            按“你的 7 天均值/目标底线”打底，再加近两晚睡眠债的 1/3（不一次补爆）和昨日重训恢复预算（+10~20 分钟）。
          </p>
        )}
      </div>
    </div>
  );
}

function sleepNote(s: SleepNeedResult): string {
  const parts = [`${s.baseSource === "target" ? "目标" : "均值"} ${fmtDuration(s.base)} 打底`];
  if (s.debtComponent !== 0) {
    parts.push(`睡眠债 ${s.debtComponent > 0 ? "+" : "-"}${Math.abs(s.debtComponent)}m`);
  }
  if (s.loadComponent > 0) parts.push(`昨日负荷 +${s.loadComponent}m`);
  return parts.join(" · ");
}
