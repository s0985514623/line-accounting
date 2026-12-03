/**
 * MCP 工具輸入的共用 zod 片段。限制值沿用 LIFF API（src/http/schemas），確保兩邊驗證規則一致。
 * 注意：工具輸入會被轉成 JSON Schema 給 agent 看，因此這裡不使用 transform（只用 refine / trim）。
 */
import { z } from 'zod';
import { isValidDateOnly } from '../domain/date-utils';
import { ENTRY_SOURCES, ENTRY_TYPES, LEDGERS } from '../domain/enums';
import { CATEGORY_NAME_MAX_LENGTH } from '../http/schemas/category';
import { TRANSACTION_AMOUNT_MAX, TRANSACTION_ITEM_MAX_LENGTH } from '../http/schemas/transaction';

export const LedgerInput = z.enum(LEDGERS).describe('帳本：personal = 個人帳、company = 公司帳');

export const EntryTypeInput = z
  .enum(ENTRY_TYPES)
  .describe('收支類型：expense = 支出、income = 收入');

export const EntrySourceInput = z
  .enum(ENTRY_SOURCES)
  .describe(
    '記帳來源：line_text = LINE 文字訊息、liff_form = LIFF 表單、mcp = AI agent 透過 MCP 新增',
  );

/** 'YYYY-MM-DD' 且日曆上存在（Asia/Taipei 的日期）。 */
export const DateOnlyInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isValidDateOnly, { message: '日期必須為合法的 YYYY-MM-DD' });

export const MonthInput = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
  .describe('月份，格式 YYYY-MM（例：2026-11）；省略 = 本月（Asia/Taipei）');

export const YearInput = z
  .number()
  .int()
  .min(2000)
  .max(2100)
  .describe('西元年（例：2026）；省略 = 今年（Asia/Taipei）');

export const RecordIdInput = z.number().int().min(1);

export const AmountInput = z
  .number()
  .int()
  .min(1)
  .max(TRANSACTION_AMOUNT_MAX)
  .describe(`金額（新台幣正整數，1 到 ${TRANSACTION_AMOUNT_MAX}）`);

export const ItemInput = z
  .string()
  .trim()
  .min(1)
  .max(TRANSACTION_ITEM_MAX_LENGTH)
  .describe(`項目名稱（例：午餐、薪資），1 到 ${TRANSACTION_ITEM_MAX_LENGTH} 字`);

export const NoteInput = z.string().nullable().describe('備註；null 或空字串 = 無備註');

export const CategoryNameInput = z
  .string()
  .trim()
  .min(1)
  .max(CATEGORY_NAME_MAX_LENGTH)
  .describe(`分類名稱，1 到 ${CATEGORY_NAME_MAX_LENGTH} 字`);

/** 備註正規化：空字串視為無備註（與 LIFF API 的 NoteSchema 一致）。 */
export function normalizeNote(note: string | null | undefined): string | null {
  return note ? note : null;
}
