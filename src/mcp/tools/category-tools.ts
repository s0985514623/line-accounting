/**
 * 分類相關 MCP 工具：list_categories、create_category、delete_category（重用 CategoryService）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ENTRY_TYPES, LEDGERS } from '../../domain/enums';
import { toCategoryDto } from '../../http/mappers';
import { CategoryNameInput, EntryTypeInput, LedgerInput, RecordIdInput } from '../schemas';
import { LEDGER_WRITE_RULE } from '../guidance';
import { runTool } from '../tool-result';
import type { McpToolDeps } from './deps';

export function registerCategoryTools(server: McpServer, deps: McpToolDeps): void {
  server.registerTool(
    'list_categories',
    {
      title: '列出分類',
      description: [
        '列出記帳分類（含 id）。新增、修改記帳或用分類篩選查詢前，先用此工具取得正確的 categoryId。',
        '每個「帳本 × 收支」各有一組分類，其中 isFallback = true 的是「其他」分類（不可刪除）。',
        '參數皆選填：ledger 只列該帳本（省略 = personal 與 company 兩個帳本都列）、entryType 只列該收支類型（省略 = 支出與收入都列）。',
        '回傳 items 陣列，每筆含 id、ledger、entryType、name、isFallback；同組內「其他」排最後。',
      ].join('\n'),
      inputSchema: {
        ledger: LedgerInput.optional(),
        entryType: EntryTypeInput.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ ledger, entryType }) =>
      runTool(deps.logger, 'list_categories', async () => {
        const ledgers = ledger ? [ledger] : LEDGERS;
        const entryTypes = entryType ? [entryType] : ENTRY_TYPES;
        const items = [];
        for (const l of ledgers) {
          for (const e of entryTypes) {
            items.push(...(await deps.categories.list(l, e)).map(toCategoryDto));
          }
        }
        return { items };
      }),
  );

  server.registerTool(
    'create_category',
    {
      title: '新增分類',
      description: [
        '在指定帳本與收支類型下新增一個分類。',
        '參數：ledger（帳本）、entryType（收支類型）、name（分類名稱，前後空白會去除）。',
        '同帳本同收支已有同名分類時會失敗（DUPLICATE_NAME）。回傳新分類（含 id）。',
        LEDGER_WRITE_RULE,
      ].join('\n'),
      inputSchema: {
        ledger: LedgerInput,
        entryType: EntryTypeInput,
        name: CategoryNameInput,
      },
    },
    (input) =>
      runTool(deps.logger, 'create_category', async () =>
        toCategoryDto(await deps.categories.create(input)),
      ),
  );

  server.registerTool(
    'delete_category',
    {
      title: '刪除分類',
      description: [
        '刪除一個分類（不可復原）。該分類底下的記帳紀錄與固定收支會改歸同帳本同收支的「其他」分類，',
        '該分類學到的關鍵字一併刪除。「其他」分類本身不可刪除（FALLBACK_CATEGORY_UNDELETABLE）。',
        '參數：id（分類 id，請先用 list_categories 確認）。',
      ].join('\n'),
      inputSchema: {
        id: RecordIdInput.describe('要刪除的分類 id'),
      },
      annotations: { destructiveHint: true },
    },
    ({ id }) =>
      runTool(deps.logger, 'delete_category', async () => {
        await deps.categories.delete(id);
        return { deleted: true, id };
      }),
  );
}
