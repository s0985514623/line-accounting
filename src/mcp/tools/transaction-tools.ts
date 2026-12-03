/**
 * 記帳紀錄相關 MCP 工具：search_transactions、create_transaction、update_transaction、delete_transaction。
 * 全部委派 TransactionService，驗證規則（分類存在、分類與帳本 / 收支一致、金額與項目長度）與 LIFF API 相同。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { todayInTaipei } from '../../domain/date-utils';
import { toTransactionDto } from '../../http/mappers';
import {
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  type TransactionPatch,
} from '../../services/transaction-service';
import {
  AmountInput,
  DateOnlyInput,
  EntrySourceInput,
  EntryTypeInput,
  ItemInput,
  LedgerInput,
  NoteInput,
  RecordIdInput,
  normalizeNote,
} from '../schemas';
import { LEDGER_WRITE_RULE } from '../guidance';
import { runTool } from '../tool-result';
import type { McpToolDeps } from './deps';

const TRANSACTION_FIELDS_DOC =
  '每筆紀錄含 id、ledger（帳本）、entryType（收支）、item（項目）、amount（金額）、categoryId、categoryName（分類名稱）、occurredOn（日期 YYYY-MM-DD）、note（備註）、source（來源：line_text = LINE 文字訊息、liff_form = LIFF 表單、mcp = AI 透過本工具新增）。';

export function registerTransactionTools(server: McpServer, deps: McpToolDeps): void {
  server.registerTool(
    'search_transactions',
    {
      title: '查詢記帳紀錄',
      description: [
        '依條件查詢記帳紀錄（收入與支出），排序為日期新到舊（同日 id 大到小）。所有條件皆選填、彼此為 AND：',
        '- from / to：日期範圍 YYYY-MM-DD，含頭尾（例：查 11 月 → from=2026-11-01、to=2026-11-30）',
        '- ledger：帳本；省略 = 同時查 personal 與 company 兩個帳本（每筆都有 ledger 欄位可區分）',
        '- entryType：收支類型；categoryId：分類 id（先用 list_categories 查）',
        '- keyword：關鍵字，不分大小寫比對「項目」或「備註」的部分文字',
        '- source：記帳來源；例如「哪些是 AI 記的」用 source = mcp',
        '- minAmount / maxAmount：金額範圍，兩者皆含邊界；「超過 N 元」請用 minAmount = N + 1，「低於 N 元」請用 maxAmount = N - 1',
        `- limit：最多回傳幾筆，預設 ${SEARCH_DEFAULT_LIMIT}、上限 ${SEARCH_MAX_LIMIT}`,
        `回傳 items（${TRANSACTION_FIELDS_DOC}）；`,
        'totalCount / totalAmount：所有符合條件紀錄的筆數與金額加總（不受 limit 影響；收入與支出直接相加，',
        '要分開看請用 byEntryType.expense / byEntryType.income 或以 entryType 篩選）；',
        'byCategory：依分類的統計陣列（categoryId、categoryName、ledger、entryType、count 筆數、amount 金額加總），',
        '依金額由大到小排序，可直接回答「某段期間（例：近三個月）各分類的收入或支出」；',
        '統計類問題請用 byCategory / byEntryType / totalAmount，不要自行加總 items。',
        'totalCount、totalAmount、byEntryType、byCategory 都以完整符合條件的資料在資料庫計算，不受 limit 影響；',
        'truncated = true 只表示 items 被 limit 截斷，還有更多符合的紀錄。',
        '修改或刪除紀錄前，請先用本工具確認目標紀錄的 id。',
      ].join('\n'),
      inputSchema: {
        from: DateOnlyInput.optional().describe('起日（含），YYYY-MM-DD'),
        to: DateOnlyInput.optional().describe('迄日（含），YYYY-MM-DD'),
        ledger: LedgerInput.optional(),
        entryType: EntryTypeInput.optional(),
        categoryId: RecordIdInput.optional().describe('分類 id'),
        keyword: z
          .string()
          .trim()
          .min(1)
          .max(50)
          .optional()
          .describe('關鍵字（不分大小寫，比對項目或備註）'),
        source: EntrySourceInput.optional(),
        minAmount: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('最小金額（含邊界）；「超過 N 元」請傳 N + 1'),
        maxAmount: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('最大金額（含邊界）；「低於 N 元」請傳 N - 1'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(SEARCH_MAX_LIMIT)
          .optional()
          .describe(`最多回傳筆數，預設 ${SEARCH_DEFAULT_LIMIT}、上限 ${SEARCH_MAX_LIMIT}`),
      },
      annotations: { readOnlyHint: true },
    },
    ({ limit, ...filter }) =>
      runTool(deps.logger, 'search_transactions', async () => {
        const result = await deps.transactions.search(filter, limit ?? SEARCH_DEFAULT_LIMIT);
        return {
          totalCount: result.totalCount,
          totalAmount: result.totalAmount,
          byEntryType: result.byEntryType,
          byCategory: result.byCategory.map((total) => ({
            categoryId: total.categoryId,
            categoryName: total.categoryName,
            ledger: total.ledger,
            entryType: total.entryType,
            count: total.count,
            amount: total.amount,
          })),
          returnedCount: result.items.length,
          limit: result.limit,
          truncated: result.truncated,
          items: result.items.map(toTransactionDto),
        };
      }),
  );

  server.registerTool(
    'create_transaction',
    {
      title: '新增記帳',
      description: [
        '新增一筆記帳紀錄（收入或支出），來源記為 mcp（與 LINE、LIFF 新增的紀錄可區分）。',
        '參數：ledger（帳本）、entryType（收支）、item（項目）、amount（金額）、categoryId（分類 id，',
        '必須屬於同一帳本與收支類型，請先用 list_categories 查詢）、occurredOn（日期 YYYY-MM-DD，省略 = 今天，',
        'Asia/Taipei）、note（備註，選填）。',
        '分類不存在回 NOT_FOUND；分類與帳本 / 收支不一致回 CATEGORY_MISMATCH。成功回傳新紀錄（含 id）。',
        LEDGER_WRITE_RULE,
      ].join('\n'),
      inputSchema: {
        ledger: LedgerInput,
        entryType: EntryTypeInput,
        item: ItemInput,
        amount: AmountInput,
        categoryId: RecordIdInput.describe('分類 id（需與帳本、收支一致）'),
        occurredOn: DateOnlyInput.optional().describe('記帳日期 YYYY-MM-DD；省略 = 今天'),
        note: NoteInput.optional(),
      },
    },
    ({ occurredOn, note, ...rest }) =>
      runTool(deps.logger, 'create_transaction', async () => {
        const created = await deps.transactions.createValidated(
          {
            ...rest,
            occurredOn: occurredOn ?? todayInTaipei(deps.clock.now()),
            note: normalizeNote(note),
          },
          'mcp',
        );
        return toTransactionDto(created);
      }),
  );

  server.registerTool(
    'update_transaction',
    {
      title: '修改記帳',
      description: [
        '部分修改一筆記帳紀錄：id 必填，其餘欄位只傳要改的（省略 = 不變）。',
        '可改：ledger、entryType、item、amount、categoryId、occurredOn（YYYY-MM-DD）、note（傳 null 或空字串 = 清除備註）。',
        '改了 ledger 或 entryType 時，分類也必須屬於新的帳本與收支，通常需要一併傳入新的 categoryId，',
        '否則會回 CATEGORY_MISMATCH 且不寫入任何變更。',
        '來源（source）不可修改，維持原值。請先用 search_transactions 確認 id。回傳 before（修改前）與 after（修改後）。',
      ].join('\n'),
      inputSchema: {
        id: RecordIdInput.describe('要修改的記帳紀錄 id'),
        ledger: LedgerInput.optional(),
        entryType: EntryTypeInput.optional(),
        item: ItemInput.optional(),
        amount: AmountInput.optional(),
        categoryId: RecordIdInput.optional().describe('新的分類 id'),
        occurredOn: DateOnlyInput.optional().describe('新的記帳日期 YYYY-MM-DD'),
        note: NoteInput.optional(),
      },
    },
    ({ id, note, ...rest }) =>
      runTool(deps.logger, 'update_transaction', async () => {
        const patch: TransactionPatch = { ...rest };
        if (note !== undefined) patch.note = normalizeNote(note);
        const { before, after } = await deps.transactions.updatePartial(id, patch);
        return { before: toTransactionDto(before), after: toTransactionDto(after) };
      }),
  );

  server.registerTool(
    'delete_transaction',
    {
      title: '刪除記帳',
      description: [
        '依 id 永久刪除一筆記帳紀錄。這是不可復原的操作（硬刪除，沒有回收桶）。',
        '呼叫前必須先用 search_transactions 查出並確認目標紀錄的 id 與內容，不要猜測 id。',
        '回傳被刪除那筆紀錄的完整內容；紀錄不存在回 NOT_FOUND。',
      ].join('\n'),
      inputSchema: {
        id: RecordIdInput.describe('要刪除的記帳紀錄 id'),
      },
      annotations: { destructiveHint: true },
    },
    ({ id }) =>
      runTool(deps.logger, 'delete_transaction', async () => ({
        deleted: toTransactionDto(await deps.transactions.deleteDetailed(id)),
      })),
  );
}
