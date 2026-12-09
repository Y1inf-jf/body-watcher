// 训练状态算法:把训练记录压成"每日负荷序列",再用三个经典模型解读当下状态。
// 纯函数、无副作用(与 recovery.ts 同风格),公式出处与适配取舍见 docs/training-algorithms.md。
//
// 负荷单位(AU):load = RPE × 时长(分钟) / 6 —— 即"RPE10 练 1 小时 = 100 AU"。
// 选这个量纲是为了对齐 TrainingPeaks CTL/ATL/TSB 的既有分区经验(+5/-10),
// 直接用 sRPE 原始量纲(400+/次)会让 form 的经验阈值完全失效。
import { localToday, type SleepSummary, type TrainingLogRow } from "./recovery";
import type { ExtraActivity } from "./session-merge";

// ---------- 每日负荷序列 ----------

export interface DailyLoadPoint {
  date: string;
  load: number; // AU,休息日 = 0
  rpeUsed: number | null;
  estimated: boolean; // RPE 为估计值(会话 RPE 和动作 RPE 都缺)
  sessions: number;
  estimatedSessions: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

// 会话 RPE 缺失时的启发式:组数 ×0.25 + 每 30 分钟 +1,夹在 [1,10]、四舍五入到 0.5。
// 例:15 组 / 53 分钟 ≈ 6.5(中高强度),7 组 / 25 分钟 ≈ 3.5(轻)。
export function estimateRpe(totalSets: number, durationMin: number): number {
  const raw = 1 + totalSets * 0.25 + durationMin / 30;
  return Math.round(clamp(raw, 1, 10) * 2) / 2;
}

// RPE 量表 1-10。训记镜像里未填的动作带的是 0 而不是空,0 一并按"未填"处理,
// 否则会混进均值把当天负荷拉到远低于实际(9/8 那次 21 个动作 15 个 0,均值被拖到 2.3)。
function validRpe(v: unknown): number | null {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n > 0 ? n : null;
}

// 单次训练 → 负荷。RPE 来源优先级:会话 rpe → 动作 rpe 均值(训记镜像)→ 个人默认 RPE → 启发式估计。
// 时长缺失时按 组数×3 分钟 估。完全空的记录返回 0。
export function sessionLoadOf(
  log: TrainingLogRow,
  opts?: { defaultRpe?: number | null }
): {
  load: number;
  rpe: number | null;
  estimated: boolean;
} {
  const exercises = log.exercises ?? [];
  const totalSets = exercises.reduce((acc, e) => acc + Number(e.sets ?? 0), 0);
  let duration = Number(log.duration ?? 0);
  if (duration <= 0 && totalSets > 0) {
    duration = totalSets * 3; // 缺时长按 组数×3分钟 估,只影响负荷量,不影响 estimated 标记
  }
  if (duration <= 0) return { load: 0, rpe: null, estimated: true };

  const exerciseRpes = exercises.map((e) => validRpe(e.rpe)).filter((v): v is number => v !== null);
  const sessionRpe =
    validRpe(log.rpe) ??
    (exerciseRpes.length > 0
      ? exerciseRpes.reduce((a, b) => a + b, 0) / exerciseRpes.length
      : null);

  // estimated 只标记"RPE 不是实填的";个人默认 RPE 用于平滑"填与不填混用"导致的跳变,仍保留 estimated 护栏。
  const estimated = sessionRpe === null;
  const fallbackRpe =
    opts?.defaultRpe != null && Number.isFinite(opts.defaultRpe) && opts.defaultRpe > 0
      ? opts.defaultRpe
      : estimateRpe(totalSets, duration);
  const rpe = sessionRpe ?? fallbackRpe;
  return { load: Math.round((rpe * duration) / 6), rpe, estimated };
}

// 构建 [today-(days-1), today] 的每日负荷序列(休息日补 0)。logs 不限排序,内部聚合。
export function buildDailyLoadSeries(
  logs: TrainingLogRow[],
  days: number,
  today: string = localToday(),
  extras: ExtraActivity[] = [],
  opts?: { defaultRpe?: number | null }
): DailyLoadPoint[] {
  const byDate = new Map<
    string,
    { load: number; rpe: number | null; estimated: boolean; sessions: number; estimatedSessions: number }
  >();
  for (const log of logs) {
    const { load, rpe, estimated } = sessionLoadOf(log, opts);
    if (load <= 0) continue;
    const day = byDate.get(log.date);
    if (day) {
      day.load += load;
      day.sessions += 1;
      if (estimated) day.estimatedSessions += 1;
      day.estimated = day.estimated || estimated;
      if (rpe !== null) day.rpe = rpe;
    } else {
      byDate.set(log.date, { load, rpe, estimated, sessions: 1, estimatedSessions: estimated ? 1 : 0 });
    }
  }

  // 手环额外活动(打球等):负荷已折算到同一量纲;不算"估计 RPE"。
  for (const a of extras) {
    if (a.load <= 0) continue;
    const day = byDate.get(a.date);
    if (day) {
      day.load += a.load;
      day.sessions += 1;
    } else {
      byDate.set(a.date, { load: a.load, rpe: null, estimated: false, sessions: 1, estimatedSessions: 0 });
    }
  }

  const series: DailyLoadPoint[] = [];
  const end = new Date(`${today}T00:00:00`);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    const datestr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const day = byDate.get(datestr);
    series.push({
      date: datestr,
      load: day ? Math.round(day.load) : 0,
      rpeUsed: day?.rpe ?? null,
      estimated: day?.estimated ?? false,
      sessions: day?.sessions ?? 0,
      estimatedSessions: day?.estimatedSessions ?? 0,
    });
  }
  return series;
}

// ---------- EWMA(指数加权移动平均) ----------

// 负荷序列窗口:91 天(约 3 个月)。EWMA 起点残余权重:CTL (1-2/43)^91≈1.3%,慢性(τ=28)≈0.2%,
// 起点是练是休对指标的影响可忽略。
export const LOAD_SERIES_DAYS = 91;
// 计数类统计(估计 RPE 次数、额外活动列表、时长修正次数)仍按近 35 天,避免卡片列出三个月条目。
const STATS_WINDOW_DAYS = 35;

// λ = 2/(τ+1)。0 起点 + 偏差校正(除以 1-(1-λ)^n):等价于对已有天数做指数加权平均。
// 旧版用首项做种子,CTL 在 35 天窗口里首日权重≈20%,指标随"窗口首日练没练"每天跳。
export function ewma(values: number[], lambda: number): number {
  if (values.length === 0) return 0;
  let acc = 0;
  for (const v of values) acc = v * lambda + acc * (1 - lambda);
  return acc / (1 - (1 - lambda) ** values.length);
}

// ---------- ACWR 急慢性负荷比(Williams 2017, EWMA 版) ----------

export type AcwrZone = "under" | "optimal" | "high" | "risk";

export interface AcwrResult {
  value: number | null;
  acute: number | null; // 7 天 EWMA 日均负荷
  chronic: number | null; // 28 天 EWMA 日均负荷
  zone: AcwrZone | null;
  note: string | null;
}

const ACWR_MIN_DAYS = 14;

// ACWR 核心(对任意日负荷序列)。RPE 侧与心率对照侧共用同一套 EWMA/分区。
function acwrFromLoads(loads: number[]): AcwrResult {
  if (loads.length < ACWR_MIN_DAYS) {
    return {
      value: null,
      acute: null,
      chronic: null,
      zone: null,
      note: `数据累计中(需 ≥${ACWR_MIN_DAYS} 天,当前 ${loads.length} 天)`,
    };
  }
  const acute = ewma(loads, 2 / (7 + 1));
  const chronic = ewma(loads, 2 / (28 + 1));
  if (chronic < 1) {
    return { value: null, acute: round1(acute), chronic: round1(chronic), zone: null, note: "近 28 天几乎没有训练负荷" };
  }
  const value = Math.round((acute / chronic) * 100) / 100;
  const zone: AcwrZone = value < 0.8 ? "under" : value <= 1.3 ? "optimal" : value <= 1.5 ? "high" : "risk";
  return { value, acute: round1(acute), chronic: round1(chronic), zone, note: null };
}

export function computeAcwr(series: DailyLoadPoint[]): AcwrResult {
  return acwrFromLoads(series.map((p) => p.load));
}

// ---------- 心率负荷对照(Fitbit 四区 TRIMP) ----------

// 手环分区秒数 → 当日心率负荷 AU:四区分钟数 × 权重 1/2/3/4(Foster TRIMP 区间系数取前四档)。
// 量纲与 sRPE 负荷同级(46 分钟轻区 ≈ 46 AU ≈ 一次轻训练),两条序列可直接对照;
// 强度训练里心率滞后于用力,心率负荷普遍低于 RPE 负荷,看的是趋势与背离不是绝对相等。
export function hrLoadAu(lightS: number, moderateS: number, vigorousS: number, peakS: number): number {
  return Math.round(((lightS + moderateS * 2 + vigorousS * 3 + peakS * 4) / 60) * 10) / 10;
}

export interface HrLoadStatus {
  load7d: number; // 截至昨天的近 7 天心率负荷 AU
  acwr: AcwrResult;
  daysWithHr: number; // 近 35 天(含今天)内有手环运动记录的天数
  daily?: HrDay[]; // 逐日明细(总览卡展开表用;agent 侧不带,payload 控制)
}

export interface HrDay {
  date: string;
  count: number; // 当日会话数
  minutes: number;
  avgHr: number | null; // 按时长加权的会话平均心率
  zones: { light: number; moderate: number; vigorous: number; peak: number }; // 停留秒数
  calories: number | null;
  load: number; // 心率负荷 AU
}

// 与 computeTrainingStatus 同口径的并行心率负荷状态:EWMA 输入截至昨天(今天的运动还没练完/同步完),
// 窗口 LOAD_SERIES_DAYS 天;早于 historyStart(设备首条同步日)的日子是"没数据"不是休息日,不进 EWMA。
// hrLoadsByDate 是"日期 → 当日心率负荷 AU"(由 hrLoadAu 从 google_daily_metrics 的分区秒数算出)。
// 没开手环运动模式的日子负荷为 0——与 RPE 侧"该练没练"含义不同,它还混着"没戴/没记录",
// 所以两者背离时先查 daysWithHr 再下结论。
export function computeHrLoadStatus(
  hrLoadsByDate: Map<string, number>,
  today: string = localToday(),
  opts: { days?: number; historyStart?: string | null } = {}
): HrLoadStatus {
  const n = opts.days ?? LOAD_SERIES_DAYS;
  const arr: { date: string; load: number }[] = [];
  const end = new Date(`${today}T00:00:00`);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setDate(d.getDate() - i);
    const datestr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    arr.push({ date: datestr, load: hrLoadsByDate.get(datestr) ?? 0 });
  }
  const settled = arr.slice(0, -1); // 截至昨天
  const hs = opts.historyStart ?? null;
  const ewmaInput = hs ? settled.filter((d) => d.date >= hs) : settled;
  const daysWithHr = arr.slice(-STATS_WINDOW_DAYS).filter((d) => d.load > 0).length;
  const acwr =
    daysWithHr === 0
      ? { value: null, acute: null, chronic: null, zone: null, note: "暂无手环运动记录,开一次运动模式即有心率负荷" }
      : acwrFromLoads(ewmaInput.map((d) => d.load));
  return {
    load7d: Math.round(settled.slice(-7).reduce((a, b) => a + b.load, 0)),
    acwr,
    daysWithHr,
  };
}

// google_daily_metrics 行 → "日期 → 心率负荷 AU"。dashboard 路由与 agent 工具共用。
export function hrLoadsByDateFromRows(
  rows: readonly { date?: string | null; [key: string]: unknown }[]
): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    if (!r.date) continue;
    const au = hrLoadAu(
      Number(r.exercise_zone_light_s ?? 0),
      Number(r.exercise_zone_moderate_s ?? 0),
      Number(r.exercise_zone_vigorous_s ?? 0),
      Number(r.exercise_zone_peak_s ?? 0)
    );
    if (au > 0) map.set(r.date, au);
  }
  return map;
}

// 近 N 天逐日心率明细,只留有手环运动记录的日子,新→旧(总览卡展开表)。
export function hrDailyFromRows(
  rows: readonly { date?: string | null; [key: string]: unknown }[],
  days = 7
): HrDay[] {
  const out: HrDay[] = [];
  for (const r of rows) {
    if (!r.date) continue;
    const count = Number(r.exercise_count ?? 0);
    const zones = {
      light: Number(r.exercise_zone_light_s ?? 0),
      moderate: Number(r.exercise_zone_moderate_s ?? 0),
      vigorous: Number(r.exercise_zone_vigorous_s ?? 0),
      peak: Number(r.exercise_zone_peak_s ?? 0),
    };
    if (count <= 0 && zones.light + zones.moderate + zones.vigorous + zones.peak <= 0) continue;
    out.push({
      date: r.date,
      count,
      minutes: Number(r.exercise_minutes ?? 0),
      avgHr: r.exercise_avg_hr == null ? null : Number(r.exercise_avg_hr),
      zones,
      calories: r.exercise_calories == null ? null : Number(r.exercise_calories),
      load: hrLoadAu(zones.light, zones.moderate, zones.vigorous, zones.peak),
    });
  }
  return out.slice(-days).reverse();
}

// ---------- Form 体力-疲劳(Banister / CTL-ATL-TSB 体系) ----------

export type FormZone = "fresh" | "neutral" | "fatigued";

export interface FormResult {
  value: number | null; // TSB = fitness - fatigue
  fitness: number | null; // CTL, τ=42d
  fatigue: number | null; // ATL, τ=7d
  zone: FormZone | null;
  note: string | null;
}

const FORM_MIN_DAYS = 21;

export function computeForm(series: DailyLoadPoint[]): FormResult {
  const loads = series.map((p) => p.load);
  if (loads.length < FORM_MIN_DAYS) {
    return {
      value: null,
      fitness: null,
      fatigue: null,
      zone: null,
      note: `数据累计中(需 ≥${FORM_MIN_DAYS} 天,当前 ${loads.length} 天)`,
    };
  }
  const fitness = ewma(loads, 2 / (42 + 1));
  const fatigue = ewma(loads, 2 / (7 + 1));
  const value = Math.round((fitness - fatigue) * 10) / 10;
  const zone: FormZone = value > 5 ? "fresh" : value >= -10 ? "neutral" : "fatigued";
  return {
    value,
    fitness: Math.round(fitness),
    fatigue: Math.round(fatigue),
    zone,
    note: null,
  };
}

// ---------- 单调性与 strain(Foster) ----------

export interface WeeklyLoadResult {
  load7d: number; // 近 7 天总负荷(AU)
  monotony: number | null; // 日均/标准差,无量纲;>2 预警
  strain: number | null; // 周负荷 × 单调性
  monotonyWarning: boolean;
}

export function computeWeeklyLoad(series: DailyLoadPoint[]): WeeklyLoadResult {
  const week = series.slice(-7).map((p) => p.load);
  const load7d = Math.round(week.reduce((a, b) => a + b, 0));
  const mean = week.reduce((a, b) => a + b, 0) / week.length;
  const variance = week.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (week.length - 1);
  const sd = Math.sqrt(variance);

  // 全周负荷几乎相同(.sd→0)时单调性趋于无穷:Foster 场景里这正是最危险的
  // "天天一样",封顶 10 表达"极高"即可。
  const monotony = mean > 0 ? round1(Math.min(mean / Math.max(sd, 0.5), 10)) : null;
  const strain = monotony !== null ? Math.round(load7d * monotony) : null;
  return {
    load7d,
    monotony,
    strain,
    monotonyWarning: monotony !== null && monotony > 2,
  };
}

// ---------- 睡眠需求推荐 ----------

export interface SleepNeedResult {
  minutes: number; // 今晚建议在床时长
  base: number; // 地板:历史均值与用户目标取较高者
  baseSource: "avg7d" | "target"; // 地板实际由哪边决定(UI 措辞用)
  debtComponent: number; // 债务补偿部分
  loadComponent: number; // 昨日负荷补偿部分
}

// 今晚该睡多久:地板取"个人近7天在床均值"与"用户目标"里较高的(设了目标就不垫底),
// 睡眠债按 1/3 偿还(不鼓励一次补爆),昨天练得重再加 20 分钟恢复预算。
// 用户设了"理想"档时以理想封顶(仍不越过 [5h,12h] 全局安全线)。
export function computeSleepNeed(
  sleep: SleepSummary,
  yesterdayLoad: number,
  targets: { targetMinutes?: number | null; idealMinutes?: number | null } = {}
): SleepNeedResult | null {
  const avg = sleep.avgInBed7d;
  const target = targets.targetMinutes ?? null;
  if (avg === null && target === null) return null;
  const base = avg === null ? target! : target === null ? avg : Math.max(avg, target);
  const baseSource: "avg7d" | "target" = target !== null && (avg === null || target > avg) ? "target" : "avg7d";
  const debt = sleep.debtMinutes ?? 0;
  const debtComponent = Math.round(clamp(debt, -90, 180) / 3);
  const loadComponent = yesterdayLoad > 250 ? 20 : yesterdayLoad > 100 ? 10 : 0;
  const hi = Math.min(720, Math.max(300, targets.idealMinutes ?? 720));
  const minutes = Math.round(clamp(base + debtComponent + loadComponent, 300, hi) / 10) * 10;
  return { minutes, base: Math.round(base), baseSource, debtComponent, loadComponent };
}

// ---------- 汇总 ----------

export interface TrainingStatus {
  series: DailyLoadPoint[]; // 近 28 天(含今天;供迷你图/工具引用)
  yesterdayLoad: number; // 昨日负荷(AU),睡眠需求的输入之一
  todayLoad: number; // 今天已练(AU),仅展示;ACWR/Form/周负荷截至昨天,今天的负荷明天计入
  asOf: string; // 决策指标截至日期(=昨天)
  acwr: AcwrResult;
  form: FormResult;
  weekly: WeeklyLoadResult;
  estimatedSessions: number; // 用了估计 RPE 的训练次数
  totalSessions: number;
  // 训记未提供任何 RPE 时开启:估算值仅用于趋势,不据此建议加量。
  allSessionsEstimated: boolean;
  durationCorrected: number; // 窗口内训练时长被手环 WORKOUT 修正的次数
  extraActivities: ExtraActivity[]; // 窗口内计入的手环额外活动(打球等)
  hr?: HrLoadStatus; // 心率负荷对照(数据来自 Google 同步,调用方有就带上)
}

// 默认 LOAD_SERIES_DAYS 天窗口。决策指标(ACWR/Form/周负荷)一律截至昨天:今天还没练完,
// 按 0 计入会把早上的 ACWR 系统性压低、TSB 偏新鲜。historyStart 为首个记录日,
// 早于它是"还没开始记录"而不是休息日,不进 EWMA。series 与 todayLoad 含今天,仅供展示。
export function computeTrainingStatus(
  logs: TrainingLogRow[],
  opts: {
    days?: number;
    today?: string;
    extraActivities?: ExtraActivity[];
    historyStart?: string | null;
    defaultRpe?: number | null;
  } = {}
): TrainingStatus {
  const days = Math.max(opts.days ?? LOAD_SERIES_DAYS, 8); // <8 天时截至昨天不足一周,周负荷会算出 NaN
  const full = buildDailyLoadSeries(logs, days, opts.today, opts.extraActivities ?? [], {
    defaultRpe: opts.defaultRpe,
  });
  const settled = full.slice(0, -1); // 截至昨天:今天未练完,按 0 计入会把早上的 ACWR/TSB 系统性压低
  const hs = opts.historyStart ?? null;
  const ewmaInput = hs ? settled.filter((p) => p.date >= hs) : settled; // 首个记录日之前是"没数据",不是休息日
  const stats = full.slice(-STATS_WINDOW_DAYS);
  const windowStart = stats[0]?.date ?? "";
  const windowEnd = stats[stats.length - 1]?.date ?? "";
  const inWindow = (d: string) => d >= windowStart && d <= windowEnd;
  const extras = (opts.extraActivities ?? []).filter((a) => a.load > 0 && inWindow(a.date));
  const estimatedSessions = stats.reduce((acc, p) => acc + p.estimatedSessions, 0);
  const totalSessions = stats.reduce((acc, p) => acc + p.sessions, 0);
  // 无 RPE 模式只看训记训练:额外活动的负荷来自心率,不该把"全部估算"判定翻掉。
  const liftingSessions = totalSessions - extras.length;
  return {
    series: full.slice(-28),
    yesterdayLoad: settled.at(-1)?.load ?? 0,
    todayLoad: full.at(-1)?.load ?? 0,
    asOf: settled.at(-1)?.date ?? "",
    acwr: computeAcwr(ewmaInput),
    form: computeForm(ewmaInput),
    weekly: computeWeeklyLoad(settled),
    estimatedSessions,
    totalSessions,
    allSessionsEstimated: liftingSessions > 0 && estimatedSessions === liftingSessions,
    durationCorrected: logs.filter((l) => l.durationSource === "wearable" && inWindow(String(l.date))).length,
    extraActivities: extras,
  };
}
