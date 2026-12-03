/**
 * 記帳紀錄資料存取（Repository）。日期以 'YYYY-MM-DD' 進出，只在此邊界轉換為 Date（R11）。
 */
import { Prisma } from '@prisma/client';
import type { EntrySource, EntryType, Ledger } from '../domain/enums';
import { formatDateOnly, parseDateOnly } from '../db/date-only';
import type { DbClient } from './category-repository';

export interface NewTransaction {
  ledger: Ledger;
  entryType: EntryType;
  item: string;
  amount: number;
  categoryId: number;
  /** YYYY-MM-DD（Asia/Taipei） */
  occurredOn: string;
  note: string | null;
  source: EntrySource;
}

/** 刪除流程顯示用的紀錄摘要。 */
export interface TransactionSummary {
  id: number;
  item: string;
  amount: number;
  /** YYYY-MM-DD */
  occurredOn: string;
}

const SUMMARY_SELECT = { id: true, item: true, amount: true, occurredOn: true } as const;

interface SummaryRow {
  id: number;
  item: string;
  amount: number;
  occurredOn: Date;
}

function toSummary(row: SummaryRow): TransactionSummary {
  return {
    id: row.id,
    item: row.item,
    amount: row.amount,
    occurredOn: formatDateOnly(row.occurredOn),
  };
}

/** LIFF 顯示用的完整紀錄（含分類名稱）。 */
export interface TransactionDetail {
  id: number;
  ledger: Ledger;
  entryType: EntryType;
  item: string;
  amount: number;
  categoryId: number;
  categoryName: string;
  /** YYYY-MM-DD */
  occurredOn: string;
  note: string | null;
  source: EntrySource;
}

/** 全欄位更新的輸入（source 不可變更）。 */
export type TransactionUpdate = Omit<NewTransaction, 'source'>;

const DETAIL_SELECT = {
  id: true,
  ledger: true,
  entryType: true,
  item: true,
  amount: true,
  categoryId: true,
  occurredOn: true,
  note: true,
  source: true,
  category: { select: { name: true } },
} as const;

interface DetailRow {
  id: number;
  ledger: Ledger;
  entryType: EntryType;
  item: string;
  amount: number;
  categoryId: number;
  occurredOn: Date;
  note: string | null;
  source: EntrySource;
  category: { name: string };
}

function toDetail(row: DetailRow): TransactionDetail {
  return {
    id: row.id,
    ledger: row.ledger,
    entryType: row.entryType,
    item: row.item,
    amount: row.amount,
    categoryId: row.categoryId,
    categoryName: row.category.name,
    occurredOn: formatDateOnly(row.occurredOn),
    note: row.note,
    source: row.source,
  };
}

/** 新增紀錄的 Prisma data（日期在此轉為 Date）。 */
function toCreateData(input: NewTransaction): Prisma.TransactionUncheckedCreateInput {
  return {
    ledger: input.ledger,
    entryType: input.entryType,
    item: input.item,
    amount: input.amount,
    categoryId: input.categoryId,
    occurredOn: parseDateOnly(input.occurredOn),
    note: input.note,
    source: input.source,
  };
}

/** 依 (收支, 分類) 彙總的金額。 */
export interface CategoryAmountTotal {
  entryType: EntryType;
  categoryId: number;
  amount: number;
}

/** 'YYYY-MM-DD' 半開區間 [start, endExclusive)。 */
/** 依 (月份, 收支) 彙總的金額。 */
export interface MonthAmountTotal {
  /** 'YYYY-MM' */
  month: string;
  entryType: EntryType;
  categoryId: number;
  amount: number;
}

export interface DateOnlyRange {
  start: string;
  endExclusive: string;
}

/** 彈性查詢條件（全部選填；未提供 = 不限）。日期為 'YYYY-MM-DD'，金額為含頭尾的閉區間。 */
export interface TransactionSearchFilter {
  /** 起日（含） */
  from?: string;
  /** 迄日（含） */
  to?: string;
  ledger?: Ledger;
  entryType?: EntryType;
  categoryId?: number;
  /** 不分大小寫比對 item 或 note 的子字串 */
  keyword?: string;
  minAmount?: number;
  maxAmount?: number;
  /** 記帳來源 */
  source?: EntrySource;
}

/** 依收支彙總的筆數與金額。 */
export interface EntryTypeTotals {
  count: number;
  amount: number;
}

/** 依分類（含帳本、收支）彙總的筆數與金額。 */
export interface CategorySearchTotal {
  categoryId: number;
  ledger: Ledger;
  entryType: EntryType;
  count: number;
  amount: number;
}

/** 查詢結果：items 受 limit 限制；統計以完整符合條件的資料計算。 */
export interface TransactionSearchResult {
  items: TransactionDetail[];
  totalCount: number;
  totalAmount: number;
  byEntryType: Record<EntryType, EntryTypeTotals>;
  /** 依金額由大到小（同金額依 categoryId 升冪） */
  byCategory: CategorySearchTotal[];
}

/**
 * Prisma 的 contains 直接組成 `ILIKE '%value%'`，不會跳脫萬用字元；
 * 以 PostgreSQL LIKE 預設跳脫字元（反斜線）跳脫 \、%、_，讓關鍵字一律視為字面文字。
 */
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function toSearchWhere(filter: TransactionSearchFilter): Prisma.TransactionWhereInput {
  const where: Prisma.TransactionWhereInput = {};
  if (filter.ledger !== undefined) where.ledger = filter.ledger;
  if (filter.entryType !== undefined) where.entryType = filter.entryType;
  if (filter.source !== undefined) where.source = filter.source;
  if (filter.categoryId !== undefined) where.categoryId = filter.categoryId;
  if (filter.from !== undefined || filter.to !== undefined) {
    where.occurredOn = {
      ...(filter.from === undefined ? {} : { gte: parseDateOnly(filter.from) }),
      ...(filter.to === undefined ? {} : { lte: parseDateOnly(filter.to) }),
    };
  }
  if (filter.minAmount !== undefined || filter.maxAmount !== undefined) {
    where.amount = {
      ...(filter.minAmount === undefined ? {} : { gte: filter.minAmount }),
      ...(filter.maxAmount === undefined ? {} : { lte: filter.maxAmount }),
    };
  }
  if (filter.keyword !== undefined) {
    const keyword = escapeLikePattern(filter.keyword);
    where.OR = [
      { item: { contains: keyword, mode: 'insensitive' } },
      { note: { contains: keyword, mode: 'insensitive' } },
    ];
  }
  return where;
}

/** Prisma「操作的紀錄不存在」（delete / update 找不到列）。 */
function isRecordNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

export class TransactionRepository {
  constructor(private readonly db: DbClient) {}

  /** 新增一筆記帳紀錄，回傳其 id。 */
  async create(input: NewTransaction): Promise<{ id: number }> {
    return this.db.transaction.create({
      data: toCreateData(input),
      select: { id: true },
    });
  }

  /** 新增一筆記帳紀錄，回傳完整紀錄（含分類名稱）。 */
  async createDetailed(input: NewTransaction): Promise<TransactionDetail> {
    const row = await this.db.transaction.create({
      data: toCreateData(input),
      select: DETAIL_SELECT,
    });
    return toDetail(row);
  }

  /**
   * 全欄位更新（source 不變），回傳更新後的完整紀錄。
   * 紀錄不存在（P2025，含併發刪除）回 null；其他例外原樣拋出。
   */
  async update(id: number, input: TransactionUpdate): Promise<TransactionDetail | null> {
    try {
      const row = await this.db.transaction.update({
        where: { id },
        data: {
          ledger: input.ledger,
          entryType: input.entryType,
          item: input.item,
          amount: input.amount,
          categoryId: input.categoryId,
          occurredOn: parseDateOnly(input.occurredOn),
          note: input.note,
        },
        select: DETAIL_SELECT,
      });
      return toDetail(row);
    } catch (error) {
      if (isRecordNotFound(error)) return null;
      throw error;
    }
  }

  /** 指定帳本、日期區間 [start, endExclusive) 內的紀錄，依日期新到舊、同日 id 大到小。 */
  async listByDateRange(ledger: Ledger, range: DateOnlyRange): Promise<TransactionDetail[]> {
    const rows = await this.db.transaction.findMany({
      where: {
        ledger,
        occurredOn: { gte: parseDateOnly(range.start), lt: parseDateOnly(range.endExclusive) },
      },
      orderBy: [{ occurredOn: 'desc' }, { id: 'desc' }],
      select: DETAIL_SELECT,
    });
    return rows.map(toDetail);
  }

  /**
   * 彈性查詢：items 依日期新到舊、同日 id 大到小，最多 limit 筆；
   * 統計（依分類 groupBy，再加總出依收支與總計）以同一組條件的完整資料在資料庫端計算，不受 limit 影響。
   */
  async search(filter: TransactionSearchFilter, limit: number): Promise<TransactionSearchResult> {
    const where = toSearchWhere(filter);
    const [rows, groups] = await Promise.all([
      this.db.transaction.findMany({
        where,
        orderBy: [{ occurredOn: 'desc' }, { id: 'desc' }],
        take: limit,
        select: DETAIL_SELECT,
      }),
      this.db.transaction.groupBy({
        by: ['categoryId', 'ledger', 'entryType'],
        where,
        _count: { _all: true },
        _sum: { amount: true },
        orderBy: [{ _sum: { amount: 'desc' } }, { categoryId: 'asc' }],
      }),
    ]);

    const byCategory: CategorySearchTotal[] = groups.map((group) => ({
      categoryId: group.categoryId,
      ledger: group.ledger,
      entryType: group.entryType,
      count: group._count._all,
      amount: group._sum.amount ?? 0,
    }));
    const byEntryType: Record<EntryType, EntryTypeTotals> = {
      expense: { count: 0, amount: 0 },
      income: { count: 0, amount: 0 },
    };
    for (const total of byCategory) {
      byEntryType[total.entryType].count += total.count;
      byEntryType[total.entryType].amount += total.amount;
    }
    return {
      items: rows.map(toDetail),
      totalCount: byEntryType.expense.count + byEntryType.income.count,
      totalAmount: byEntryType.expense.amount + byEntryType.income.amount,
      byEntryType,
      byCategory,
    };
  }

  /** 依 id 取完整紀錄（含分類名稱）；不存在回 null。 */
  async findDetailById(id: number): Promise<TransactionDetail | null> {
    const row = await this.db.transaction.findUnique({ where: { id }, select: DETAIL_SELECT });
    return row ? toDetail(row) : null;
  }

  /**
   * 以單一 DELETE 刪除並回傳被刪除列的完整內容（含分類名稱）。
   * 紀錄不存在（P2025）回 null；其他例外原樣拋出。
   */
  async deleteDetailedById(id: number): Promise<TransactionDetail | null> {
    try {
      const row = await this.db.transaction.delete({ where: { id }, select: DETAIL_SELECT });
      return toDetail(row);
    } catch (error) {
      if (isRecordNotFound(error)) return null;
      throw error;
    }
  }

  /** 依 id 取紀錄摘要；不存在回 null。 */
  async findSummaryById(id: number): Promise<TransactionSummary | null> {
    const row = await this.db.transaction.findUnique({ where: { id }, select: SUMMARY_SELECT });
    return row ? toSummary(row) : null;
  }

  /**
   * 以單一 DELETE 刪除並回傳被刪除列的摘要（不先查再刪，避免 TOCTOU）。
   * 紀錄不存在（P2025）回 null；其他例外原樣拋出。
   */
  async deleteById(id: number): Promise<TransactionSummary | null> {
    try {
      const row = await this.db.transaction.delete({ where: { id }, select: SUMMARY_SELECT });
      return toSummary(row);
    } catch (error) {
      if (isRecordNotFound(error)) return null;
      throw error;
    }
  }

  /** 指定帳本、日期區間 [start, endExclusive) 內，依 (收支, 分類) 彙總金額。 */
  async sumByCategory(ledger: Ledger, range: DateOnlyRange): Promise<CategoryAmountTotal[]> {
    const groups = await this.db.transaction.groupBy({
      by: ['entryType', 'categoryId'],
      where: {
        ledger,
        occurredOn: { gte: parseDateOnly(range.start), lt: parseDateOnly(range.endExclusive) },
      },
      _sum: { amount: true },
      orderBy: [{ entryType: 'asc' }, { categoryId: 'asc' }],
    });
    return groups.map((group) => ({
      entryType: group.entryType,
      categoryId: group.categoryId,
      amount: group._sum.amount ?? 0,
    }));
  }

  /** 指定帳本、日期區間 [start, endExclusive) 內，依 (月份 'YYYY-MM', 收支, 分類) 彙總金額。 */
  async sumByMonth(ledger: Ledger, range: DateOnlyRange): Promise<MonthAmountTotal[]> {
    const rows = await this.db.$queryRaw<
      { month: string; entry_type: EntryType; category_id: number; amount: bigint | number }[]
    >`
      SELECT to_char(occurred_on, 'YYYY-MM') AS month,
             entry_type::text AS entry_type,
             category_id,
             SUM(amount) AS amount
      FROM transactions
      WHERE ledger = ${ledger}::ledger
        AND occurred_on >= ${range.start}::date
        AND occurred_on < ${range.endExclusive}::date
      GROUP BY 1, 2, 3
      ORDER BY 1, 2, 3`;
    return rows.map((row) => ({
      month: row.month,
      entryType: row.entry_type,
      categoryId: Number(row.category_id),
      amount: Number(row.amount),
    }));
  }

  /** 將指向 fromCategoryId 的全部紀錄改指向 toCategoryId，回傳更新筆數。 */
  async reassignCategory(fromCategoryId: number, toCategoryId: number): Promise<number> {
    const result = await this.db.transaction.updateMany({
      where: { categoryId: fromCategoryId },
      data: { categoryId: toCategoryId },
    });
    return result.count;
  }
}
