/**
 * 記帳 API client：回應中的 source 值（line_text / liff_form / mcp）都必須能解析。
 * AI agent 透過遠端 MCP 新增的紀錄 source = mcp；若前端 schema 不認得，整個列表解析失敗、LIFF 列表頁會壞。
 *
 * 執行：npm --prefix web test -- src/api/transactions.test.ts
 */
import { describe, expect, it } from 'vitest';
import { transactionSchema } from './schemas';
import { fetchTransactions } from './transactions';
import { addMockTransaction } from '../test/mocks/handlers';

const base = {
  id: 300,
  ledger: 'personal' as const,
  entryType: 'expense' as const,
  item: 'AI 記的午餐',
  amount: 150,
  categoryId: 1,
  categoryName: '餐飲',
  occurredOn: '2026-11-20',
  note: null,
};

describe('transactionSchema / source', () => {
  it.each(['line_text', 'liff_form', 'mcp'])('source = %s 可解析', (source) => {
    expect(transactionSchema.parse({ ...base, source }).source).toBe(source);
  });

  it('未知的 source 仍視為不合法回應', () => {
    expect(transactionSchema.safeParse({ ...base, source: 'unknown' }).success).toBe(false);
  });
});

describe('fetchTransactions', () => {
  it('列表含 source = mcp 的紀錄時正常回傳（不因新來源整頁失敗）', async () => {
    addMockTransaction({ ...base, source: 'mcp' });

    const items = await fetchTransactions('2026-11', 'personal');

    expect(items.find((item) => item.id === 300)).toMatchObject({ source: 'mcp', item: 'AI 記的午餐' });
    expect(items.some((item) => item.source === 'line_text')).toBe(true);
  });
});
