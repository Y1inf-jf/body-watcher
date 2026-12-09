"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import Section from "./ui/Section";
import Tag from "./ui/Tag";
import type { NextSessionAdvice } from "@/lib/next-session";

export default function NextSessionCard({ data }: { data: NextSessionAdvice | null | undefined }) {
  const [selected, setSelected] = useState<string | null>(null);
  if (!data || data.splits.length === 0) return null;

  const activeName = selected && data.splits.some((s) => s.split === selected) ? selected : data.recommendedSplit;
  const active = data.splits.find((s) => s.split === activeName) ?? data.splits[0];
  const isRecommended = active.split === data.recommendedSplit;

  return (
    <Section
      index="05"
      title="下次课参考"
      className="animate-fade-up"
      aside={
        <div className="flex flex-wrap items-center gap-1.5">
          {data.splits.map((s) => {
            const on = s.split === active.split;
            const rec = s.split === data.recommendedSplit;
            return (
              <button
                key={s.split}
                type="button"
                onClick={() => setSelected(s.split)}
                aria-pressed={on}
                className="chip"
              >
                {rec && <span className="h-1.5 w-1.5 rounded-full bg-zone-green" aria-hidden="true" />}
                {s.split}
              </button>
            );
          })}
        </div>
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-3 lg:col-span-6">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
            {isRecommended && <Tag tone="green">建议轮换</Tag>}
            <span className="font-mono">
              上次 {active.lastDate.slice(5)} · {active.daysSince === 0 ? "今天" : `${active.daysSince} 天前`}
            </span>
            {active.duration ? <span className="font-mono">· {active.duration} 分钟</span> : null}
            {active.volume ? <span className="font-mono">· 容量 {active.volume} kg</span> : null}
          </div>

          <ul className="space-y-2 text-sm leading-relaxed text-ink-2">
            {active.tips.map((t, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="font-mono text-xs text-ink-3">0{i + 1}</span>
                <span className="min-w-0">{t}</span>
              </li>
            ))}
          </ul>

          <div className="pt-1">
            <Link
              href={`/plan?prompt=${encodeURIComponent(active.coachPrompt)}&auto=1`}
              className="btn btn-secondary btn-sm"
            >
              问 AI 教练细化「{active.split}」
              <ArrowUpRight size={13} />
            </Link>
          </div>
        </div>

        <div className="min-w-0 lg:col-span-6 lg:border-l lg:border-line lg:pl-8">
          <div className="mb-2 text-xs text-ink-3">上次「{active.split}」实绩</div>
          <dl className="divide-y divide-line border-y border-line">
            {active.lifts.map((l) => (
              <div key={l.name} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                <dt className="min-w-0 truncate text-ink">
                  {l.name}
                  <span className="ml-2 text-xs text-ink-3">{l.muscleGroup}</span>
                </dt>
                <dd className="shrink-0 font-mono text-xs tabular-nums text-ink-2">
                  {l.topWeight !== null ? `${l.topWeight}kg · ` : ""}
                  {l.repsSummary}
                  {l.rpeSummary ? ` · ${l.rpeSummary}` : ""}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </Section>
  );
}
