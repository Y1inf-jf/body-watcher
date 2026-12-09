// 训记 App Open API 同步:把训练记录镜像进本地 training_log / training_exercise。
// API 语义见训记官方"训练数据 Open API Skill";礼貌规则:历史非空日期不重复请求
// (xunji_fetch_log 记录已拉取日期,force 或最近 2 天窗口才重拉)。
import { gunzipSync } from "node:zlib";
import {
  getEmptyFetchedDatestrs,
  getFetchedDatestrs,
  markDatestrFetched,
  pruneXunjiTrainingsForDate,
  upsertXunjiTraining,
  type XunjiExerciseRow,
} from "@/lib/db";

const API_BASE = "https://trains.xunjiapp.cn";
const SCHEMA_VERSION = "train_open_api_v2";
const DAY_MS = 24 * 60 * 60 * 1000;
const ALWAYS_REFRESH_DAYS = 2;
const DEFAULT_TIMEZONE = "Asia/Shanghai";

// 训记 movement.type 与内置肌群枚举映射(优先于动作名正则)。
const MOVEMENT_TYPE_RULES: [RegExp, string][] = [
  [/腹|核心/, "核心"],
  [/腿|臀|股|腘|小腿|髋/, "腿"],
  [/胸/, "胸"],
  [/肩|三角/, "肩"],
  [/背|斜方/, "背"],
  [/二头|三头|手臂|前臂|肱/, "手臂"],
];

// 训记未返回 movement.type 时,按动作名关键词推断;顺序敏感(如"直立划船"先于"划船"命中肩,"抬腿"先于"腿"命中核心)。
const MUSCLE_RULES: [RegExp, string][] = [
  [/平板|卷腹|举腿|抬腿|腹|核心|俄罗斯转体/, "核心"],
  [/蹲|腿|臀|硬拉|弓步|腿弯举|腿屈伸|提踵|史密斯|髋/, "腿"],
  // 反向飞鸟练三角肌后束,必须排在"飞鸟→胸"之前;后束同理。
  [/反向飞鸟|反飞鸟|后束/, "肩"],
  [/卧推|卧|胸|飞鸟|夹胸|俯卧撑/, "胸"],
  [/推举|肩|侧平举|面拉|直立划船/, "肩"],
  [/划船|下拉|引体|背|直臂下压/, "背"],
  [/弯举|臂屈伸|二头|三头|下压|臂/, "手臂"],
];

export function inferMuscleGroup(name: string, movementType?: string): string {
  const typeTrimmed = movementType?.trim();
  if (typeTrimmed) {
    for (const [re, group] of MOVEMENT_TYPE_RULES) {
      if (re.test(typeTrimmed)) return group;
    }
  }
  for (const [re, group] of MUSCLE_RULES) {
    if (re.test(name)) return group;
  }
  return "其他";
}

export function isXunjiConfigured(): boolean {
  return Boolean(process.env.XUNJI_API_KEY);
}

// 手机健康 App 自动回灌的条目(与真实训练同起止时间),跳过避免重复。
function isHealthMirrorTrain(train: RawTrain): boolean {
  return /^运动类型\s*\d*$/.test((train.title ?? "").trim());
}

export interface RawDropSet {
  done?: boolean;
  weight?: string | number;
  unit?: string;
  reps?: string | number;
  rpe?: string | number;
}

export interface RawSet {
  done?: boolean;
  weight?: string | number;
  unit?: string;
  reps?: string | number;
  rpe?: string | number;
  dropSets?: RawDropSet[];
  setType?: string;
  selfWeight?: boolean;
  leftWeight?: string | number;
  items?: { name?: string; set?: RawSet }[];
}

export interface RawMovement {
  name?: string;
  type?: string;
  exetype?: string;
  singleSide?: boolean;
  sets?: RawSet[];
}

export interface RawTrain {
  title?: string;
  datestr?: string;
  start?: number;
  end?: number;
  localid?: number;
  note?: string;
  movements?: RawMovement[];
}

// 出站超时 30s:与 Google 侧一致。没有它时单次请求挂住会一直阻塞,
// 而 runXunjiSync 的 _running 护栏是"共享同一次同步"而非"超时放弃",挂死即不再自愈。
const FETCH_TIMEOUT_MS = 30_000;

export function parseTrainsResponse(jsonText: string): RawTrain[] {
  let body: unknown;
  try {
    body = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`训记返回非法 JSON: ${(err as Error).message}`);
  }
  if (!body || typeof body !== "object") {
    throw new Error(`训记响应格式异常: ${jsonText.slice(0, 160)}`);
  }
  const obj = body as { res?: { trains?: unknown } };
  if (!obj.res || !Array.isArray(obj.res.trains)) {
    throw new Error(`训记响应缺少 res.trains: ${jsonText.slice(0, 160)}`);
  }
  return obj.res.trains as RawTrain[];
}

async function fetchTrainDate(datestr: string): Promise<RawTrain[]> {
  const res = await fetch(`${API_BASE}/api_trains_for_llm_v2`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.XUNJI_API_KEY ?? ""}`,
      "content-type": "application/json",
      "accept-encoding": "gzip",
    },
    body: JSON.stringify({ schema_version: SCHEMA_VERSION, datestr, include_full_data: true }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 401) throw new Error("训记 API Key 无效(401)");
  if (res.status === 429) throw new Error("训记接口限流(429),稍后再试");
  if (!res.ok) throw new Error(`训记接口 HTTP ${res.status}`);
  // 兼容服务端无条件 gzip:undici 通常自动解压,若仍拿到 gzip 魔数则手动解。
  const buf = Buffer.from(await res.arrayBuffer());
  const jsonText = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  return parseTrainsResponse(jsonText);
}

function num(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// 训记用 0 表示"未填 RPE"(量表 1-10),入库前归一成 null,别让 0 混进负荷计算。
function numRpe(v: string | number | undefined | null): number | null {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
}

function toKg(weight: number | null, unit?: string): number | null {
  if (weight === null) return null;
  const u = unit?.trim().toLowerCase();
  if (u === "lb" || u === "lbs") {
    return Math.round(weight * 0.45359237 * 10) / 10;
  }
  return weight;
}

function pushDropSets(
  rows: XunjiExerciseRow[],
  exerciseName: string,
  muscleGroup: string,
  dropSets: RawDropSet[] | undefined,
  parentUnit: string | undefined,
  parentRpe: string | number | undefined
) {
  if (!Array.isArray(dropSets)) return;
  for (const ds of dropSets) {
    if (ds.done === false) continue;
    const reps = num(ds.reps);
    const weight = toKg(num(ds.weight), ds.unit ?? parentUnit);
    if (reps === null && weight === null) continue;
    rows.push({
      exercise_name: exerciseName,
      muscle_group: muscleGroup,
      reps,
      weight,
      rpe: numRpe(ds.rpe ?? parentRpe),
    });
  }
}

export function collectExerciseRows(train: RawTrain): XunjiExerciseRow[] {
  const rows: XunjiExerciseRow[] = [];
  for (const movement of train.movements ?? []) {
    const moveName = movement.name || "未知动作";
    const moveGroup = inferMuscleGroup(movement.name ?? "", movement.type);
    for (const set of movement.sets ?? []) {
      // 未打勾的组是预设模板占位,不能算进真实训练量。
      if (set.done === false) continue;
      // 超级组:子动作展平成独立行;普通组直接映射。
      if (set.items && set.items.length > 0) {
        for (const item of set.items) {
          const inner = item.set ?? {};
          if (inner.done === false) continue;
          const itemName = item.name || moveName;
          const itemGroup = inferMuscleGroup(item.name || movement.name || "", item.name ? undefined : movement.type);
          const itemUnit = inner.unit ?? set.unit;
          rows.push({
            exercise_name: itemName,
            muscle_group: itemGroup,
            reps: num(inner.reps),
            weight: toKg(num(inner.weight), itemUnit),
            rpe: numRpe(inner.rpe),
          });
          pushDropSets(rows, itemName, itemGroup, inner.dropSets, itemUnit, inner.rpe);
        }
      } else {
        rows.push({
          exercise_name: moveName,
          muscle_group: moveGroup,
          reps: num(set.reps),
          weight: toKg(num(set.weight), set.unit),
          rpe: numRpe(set.rpe),
        });
        pushDropSets(rows, moveName, moveGroup, set.dropSets, set.unit, set.rpe);
      }
    }
  }
  return rows;
}

export function formatXunjiDate(date: Date, timeZone?: string): string {
  const tz = timeZone ?? (process.env.XUNJI_TIMEZONE?.trim() || DEFAULT_TIMEZONE);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function selectDatesToFetch(opts: {
  days: number;
  force: boolean;
  fetched: Set<string>;
  emptyDays: Set<string>;
  now?: Date;
  timeZone?: string;
}): string[] {
  const days = Math.min(Math.max(opts.days, 1), 366);
  const now = opts.now ?? new Date();
  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * DAY_MS);
    const datestr = formatXunjiDate(d, opts.timeZone);
    // 今天与昨天(i < ALWAYS_REFRESH_DAYS)每次同步必重拉,防止训练中途快照锁死当日缓存。
    if (i < ALWAYS_REFRESH_DAYS || opts.force || !opts.fetched.has(datestr) || opts.emptyDays.has(datestr)) {
      dates.push(datestr);
    }
  }
  return dates;
}

export interface XunjiSyncResult {
  status: "success" | "partial" | "error";
  dates: string[];
  created: number;
  updated: number;
  deleted: number;
  skippedHealthMirrors: number;
  errors: string[];
}

async function syncAll(opts: { days: number; force: boolean }): Promise<XunjiSyncResult> {
  const errors: string[] = [];
  let created = 0;
  let updated = 0;
  let deleted = 0;
  let skippedHealthMirrors = 0;
  const touchedDates: string[] = [];

  // 上限 366:足够一次全量回填一年;日常同步只传 7。
  const fetched = new Set(getFetchedDatestrs());
  // 当日 0 条 ≠ 确认休息:训练可能是之后才录入/上传的,这类日期每次同步都重新查一次。
  const emptyDays = new Set(getEmptyFetchedDatestrs());
  const dates = selectDatesToFetch({
    days: opts.days,
    force: opts.force,
    fetched,
    emptyDays,
  });

  for (const datestr of dates) {
    // 批量回填时限速,避免短时间打满接口。
    if (dates.length > 5) {
      await new Promise((r) => setTimeout(r, 300));
    }
    try {
      const trains = await fetchTrainDate(datestr);
      const validExternalIds: string[] = [];
      for (const train of trains) {
        if (isHealthMirrorTrain(train)) {
          skippedHealthMirrors += 1;
          continue;
        }
        if (!train.localid) continue;
        const rows = collectExerciseRows(train);
        // 误触创建的空训练或全部未打勾的预设模板不入库。
        if (rows.length === 0) continue;
        const extId = String(train.localid);
        validExternalIds.push(extId);
        const durationMinutes =
          train.start && train.end ? Math.max(1, Math.round((train.end - train.start) / 60000)) : 0;
        const { created: isCreated } = upsertXunjiTraining(
          {
            date: datestr,
            title: train.title ?? null,
            duration: durationMinutes,
            notes: train.note ?? null,
            external_id: extId,
          },
          rows
        );
        if (isCreated) created += 1;
        else updated += 1;
      }
      deleted += pruneXunjiTrainingsForDate(datestr, validExternalIds);
      markDatestrFetched(datestr, validExternalIds.length);
      touchedDates.push(datestr);
    } catch (err) {
      // 失败的 datestr 不标记,下次同步自动重试,也不清理本地既有记录。
      errors.push(`${datestr}: ${(err as Error).message}`);
    }
  }

  const status: XunjiSyncResult["status"] =
    errors.length === 0 ? "success" : touchedDates.length > 0 ? "partial" : "error";
  return { status, dates: touchedDates, created, updated, deleted, skippedHealthMirrors, errors };
}

let _running: Promise<XunjiSyncResult> | null = null;

export function runXunjiSync(opts: { days?: number; force?: boolean } = {}): Promise<XunjiSyncResult> {
  if (_running) return _running;
  _running = syncAll({ days: opts.days ?? 7, force: opts.force ?? false }).finally(() => {
    _running = null;
  });
  return _running;
}
