import { getIdentityDb } from "@/db/identity";
import {
  SURVEY_MAINTAIN_OPTIONS,
  SURVEY_MODEL_KEYS,
  SURVEY_MODEL_META,
  SURVEY_MONTHLY_SPENDS,
  type SurveyListResponse,
  type SurveyMaintainOption,
  type SurveyModelKey,
  type SurveyMonthlySpend,
  type SurveyRecord,
  type SurveySummary,
} from "@/lib/survey";

export const MAX_SURVEY_NAME_LENGTH = 32;
export const MIN_SURVEY_STUDENT_ID_LENGTH = 4;
export const MAX_SURVEY_STUDENT_ID_LENGTH = 32;
export const MAX_SURVEY_OTHER_MODEL_LENGTH = 120;
export const MAX_SURVEY_NOTE_LENGTH = 500;
export const MAX_SURVEY_PER_HOUR_PER_BUCKET = 30;

const STUDENT_ID_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

export class SurveyRateLimitError extends Error {
  constructor(message = "提交过于频繁，请稍后再试") {
    super(message);
    this.name = "SurveyRateLimitError";
  }
}

function sanitizeSingleLine(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeMultiline(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

export function normalizeStudentId(raw: string): string {
  return raw.trim().replace(/\s+/g, "").toUpperCase();
}

function parseModelsJson(raw: unknown): SurveyModelKey[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<SurveyModelKey>();
    for (const item of parsed) {
      if (typeof item === "string" && SURVEY_MODEL_KEYS.includes(item as SurveyModelKey)) {
        seen.add(item as SurveyModelKey);
      }
    }
    return [...seen];
  } catch {
    return [];
  }
}

function mapSurveyRow(row: Record<string, unknown>): SurveyRecord {
  const monthlySpend = SURVEY_MONTHLY_SPENDS.includes(row.monthly_spend as SurveyMonthlySpend)
    ? (row.monthly_spend as SurveyMonthlySpend)
    : "free_0";
  const willingToMaintain = SURVEY_MAINTAIN_OPTIONS.includes(row.willing_to_maintain as SurveyMaintainOption)
    ? (row.willing_to_maintain as SurveyMaintainOption)
    : "no";
  return {
    id: Number(row.id),
    studentId: String(row.student_id ?? ""),
    name: String(row.name ?? ""),
    monthlySpend,
    models: parseModelsJson(row.models_json),
    otherModel: String(row.other_model ?? ""),
    willingToMaintain,
    note: String(row.note ?? ""),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

export interface SubmitSurveyInput {
  name: string;
  studentId: string;
  monthlySpend: SurveyMonthlySpend;
  models: SurveyModelKey[];
  otherModel?: string;
  willingToMaintain: SurveyMaintainOption;
  note?: string;
  rateBucket?: string;
}

export function submitSurveyResponse(
  input: SubmitSurveyInput,
  nowMs = Date.now(),
): { item: SurveyRecord; updated: boolean } {
  const name = sanitizeSingleLine(input.name);
  if (name.length < 1) {
    throw new Error("请填写你的姓名");
  }
  if (name.length > MAX_SURVEY_NAME_LENGTH) {
    throw new Error(`姓名不能超过 ${MAX_SURVEY_NAME_LENGTH} 个字符`);
  }

  const studentId = normalizeStudentId(input.studentId);
  if (!STUDENT_ID_PATTERN.test(studentId)) {
    throw new Error(`学号需为 ${MIN_SURVEY_STUDENT_ID_LENGTH}–${MAX_SURVEY_STUDENT_ID_LENGTH} 位字母、数字或连字符`);
  }

  if (!SURVEY_MONTHLY_SPENDS.includes(input.monthlySpend)) {
    throw new Error("请选择每月 AI 花销区间");
  }

  const models = [...new Set(input.models.filter((item): item is SurveyModelKey => SURVEY_MODEL_KEYS.includes(item)))];
  const otherModel = sanitizeSingleLine(input.otherModel ?? "");
  if (otherModel.length > MAX_SURVEY_OTHER_MODEL_LENGTH) {
    throw new Error(`其他模型说明不能超过 ${MAX_SURVEY_OTHER_MODEL_LENGTH} 个字符`);
  }
  if (otherModel && !models.includes("other")) {
    models.push("other");
  }
  if (models.length === 0) {
    throw new Error("请至少选择一项你使用的 AI 模型或工具");
  }
  if (models.length === 1 && models[0] === "other" && !otherModel) {
    throw new Error("选择「其他」时请补充具体使用的模型或工具名称");
  }

  if (!SURVEY_MAINTAIN_OPTIONS.includes(input.willingToMaintain)) {
    throw new Error("请选择是否愿意参与维护网站");
  }

  const note = sanitizeMultiline(input.note ?? "");
  if (note.length > MAX_SURVEY_NOTE_LENGTH) {
    throw new Error(`补充说明不能超过 ${MAX_SURVEY_NOTE_LENGTH} 个字符`);
  }

  const nowIso = new Date(nowMs).toISOString();
  const bucketKey = `survey:${(input.rateBucket ?? "default").slice(0, 64)}`;
  const db = getIdentityDb();

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM login_limits WHERE bucket LIKE 'survey:%' AND expires_at <= ?").run(nowMs);
    const limitRow = db
      .prepare("SELECT count, expires_at FROM login_limits WHERE bucket = ?")
      .get(bucketKey) as { count?: number; expires_at?: number } | undefined;
    if (limitRow && Number(limitRow.expires_at ?? 0) > nowMs && Number(limitRow.count ?? 0) >= MAX_SURVEY_PER_HOUR_PER_BUCKET) {
      db.exec("ROLLBACK");
      throw new SurveyRateLimitError("提交过于频繁，请稍后再试");
    }
    if (limitRow && Number(limitRow.expires_at ?? 0) > nowMs) {
      db.prepare("UPDATE login_limits SET count = count + 1 WHERE bucket = ?").run(bucketKey);
    } else {
      db.prepare("INSERT OR REPLACE INTO login_limits (bucket, count, expires_at) VALUES (?, 1, ?)").run(
        bucketKey,
        nowMs + 3_600_000,
      );
    }

    const existing = db
      .prepare("SELECT id, name FROM ai_survey_responses WHERE student_id = ?")
      .get(studentId) as { id?: number; name?: string } | undefined;
    if (existing?.id && sanitizeSingleLine(String(existing.name ?? "")).toLowerCase() !== name.toLowerCase()) {
      db.exec("ROLLBACK");
      throw new Error("该学号已有提交记录，更新信息需填写与首次提交一致的姓名");
    }
    const updated = Boolean(existing?.id);
    const modelsJson = JSON.stringify(models);

    if (updated) {
      db.prepare(`
        UPDATE ai_survey_responses
        SET name = ?,
            monthly_spend = ?,
            models_json = ?,
            other_model = ?,
            willing_to_maintain = ?,
            note = ?,
            updated_at = ?
        WHERE student_id = ?
      `).run(name, input.monthlySpend, modelsJson, otherModel, input.willingToMaintain, note, nowIso, studentId);
    } else {
      db.prepare(`
        INSERT INTO ai_survey_responses (
          student_id, name, monthly_spend, models_json, other_model,
          willing_to_maintain, note, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(studentId, name, input.monthlySpend, modelsJson, otherModel, input.willingToMaintain, note, nowIso, nowIso);
    }

    const row = db
      .prepare("SELECT * FROM ai_survey_responses WHERE student_id = ?")
      .get(studentId) as Record<string, unknown>;
    db.exec("COMMIT");
    return { item: mapSurveyRow(row), updated };
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // already rolled back
    }
    throw error;
  }
}

export function buildSurveySummary(allItems: readonly SurveyRecord[]): SurveySummary {
  const maintainCounts: Record<SurveyMaintainOption, number> = { yes: 0, maybe: 0, no: 0 };
  const spendCounts: Record<SurveyMonthlySpend, number> = {
    free_0: 0,
    "1_30": 0,
    "31_100": 0,
    "101_200": 0,
    "201_500": 0,
    "500_plus": 0,
  };
  const modelMap = new Map<SurveyModelKey, number>();

  for (const item of allItems) {
    maintainCounts[item.willingToMaintain] += 1;
    spendCounts[item.monthlySpend] += 1;
    for (const key of item.models) {
      modelMap.set(key, (modelMap.get(key) ?? 0) + 1);
    }
  }

  const modelCounts = [...modelMap.entries()]
    .map(([key, count]) => ({
      key,
      label: SURVEY_MODEL_META[key]?.label ?? key,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-CN"));

  return {
    total: allItems.length,
    maintainCounts,
    spendCounts,
    modelCounts,
  };
}

export function listSurveyResponses(filters?: {
  maintain?: SurveyMaintainOption | "all";
}): SurveyListResponse {
  const db = getIdentityDb();
  const allRows = db
    .prepare("SELECT * FROM ai_survey_responses ORDER BY updated_at DESC, id DESC")
    .all() as Record<string, unknown>[];
  const allItems = allRows.map(mapSurveyRow);
  const summary = buildSurveySummary(allItems);

  const maintain = filters?.maintain;
  const items =
    maintain && maintain !== "all" && SURVEY_MAINTAIN_OPTIONS.includes(maintain)
      ? allItems.filter((item) => item.willingToMaintain === maintain)
      : allItems;

  return { items, summary };
}

export function deleteSurveyResponseByAdmin(id: number): boolean {
  const db = getIdentityDb();
  const res = db.prepare("DELETE FROM ai_survey_responses WHERE id = ?").run(id);
  return Number(res.changes ?? 0) > 0;
}
