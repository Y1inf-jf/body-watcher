"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import Disclosure from "./ui/Disclosure";

interface WeeklyReportRow {
  id: number;
  week_start: string;
  week_end: string;
  content: string;
  created_at: string;
}

export default function WeeklySummary() {
  const [reports, setReports] = useState<WeeklyReportRow[]>([]);
  const [generating, setGenerating] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    fetch("/api/reports?kind=weekly")
      .then((r) => r.json())
      .then((d) => setReports(d.reports ?? []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const generate = async () => {
    setGenerating(true);
    setError(false);
    setText("");
    abortRef.current = new AbortController();

    try {
      const res = await fetch("/api/agent?mode=summary", {
        method: "POST",
        signal: abortRef.current.signal,
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) return;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        setText((prev) => prev + decoder.decode(value, { stream: true }));
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(true);
    } finally {
      setGenerating(false);
      setTimeout(load, 1500);
    }
  };

  const remove = async (id: number) => {
    if (!window.confirm("删除这份周报？不可恢复。")) return;
    await fetch(`/api/reports?kind=weekly&id=${id}`, { method: "DELETE" });
    load();
  };

  const latest = reports[0];
  const older = reports.slice(1);

  return (
    <div className="animate-fade-up">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div>
          <h3 className="text-sm font-medium text-ink">本周训练总结</h3>
          <p className="mt-0.5 text-xs text-ink-3">周日晚 / 周一自动生成存档，也可随时手动刷新</p>
        </div>
        <div className="flex gap-2">
          <button onClick={generate} disabled={generating} className="btn btn-secondary btn-sm">
            <Sparkles size={12} strokeWidth={2} />
            {generating ? "分析中..." : latest ? "重新生成" : "生成总结"}
          </button>
          {generating && (
            <button onClick={() => abortRef.current?.abort()} className="btn btn-ghost btn-sm">
              取消
            </button>
          )}
        </div>
      </div>

      {(text || error) && (
        <pre className="mt-4 whitespace-pre-wrap font-sans text-sm leading-relaxed text-ink-2">
          {error ? "生成失败，请检查 API Key 配置" : text}
        </pre>
      )}

      {!text && !error && latest && (
        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between gap-3 text-xs text-ink-3">
            <span className="font-mono">
              {latest.week_start.slice(5)} ~ {latest.week_end.slice(5)}
            </span>
            <span className="font-mono">生成于 {latest.created_at.slice(5, 16)}</span>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-ink-2">
            {latest.content}
          </pre>
        </div>
      )}

      {older.length > 0 && (
        <div className="mt-6">
          <div className="mb-1 text-xs text-ink-3">历史周报（{older.length}）</div>
          <div className="divide-y divide-line border-y border-line">
            {older.map((r) => (
              <Disclosure
                key={r.id}
                summary={
                  <span className="font-mono text-sm text-ink">
                    {r.week_start.slice(5)} ~ {r.week_end.slice(5)}
                  </span>
                }
                meta={<span className="font-mono text-[11px] text-ink-3">{r.created_at.slice(5, 16)}</span>}
                actions={
                  <button
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      remove(r.id);
                    }}
                    className="grid h-8 w-8 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-2 hover:text-zone-red"
                    aria-label="删除该周报"
                  >
                    <Trash2 size={14} />
                  </button>
                }
              >
                <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-ink-2">
                  {r.content}
                </pre>
              </Disclosure>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
