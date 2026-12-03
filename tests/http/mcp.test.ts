/**
 * HTTP 測試：遠端 MCP 端點（src/mcp/）——以 supertest 送出真實的 MCP JSON-RPC 請求（Streamable HTTP, stateless）。
 *
 * 執行：TEST_DATABASE_URL=postgresql://test:test@localhost:5434/test npx vitest run tests/http/mcp.test.ts
 *
 * 契約：
 *   - 未設定 MCP_API_TOKEN（config.mcpApiToken）→ /mcp 不掛載（一般 404）
 *   - 已設定 → POST /mcp 需 `Authorization: Bearer <token>`；缺少 / 錯誤 → 401 UNAUTHENTICATED，不碰資料
 *   - token 正確 → initialize、tools/list、tools/call 正常；領域錯誤 → result.isError = true（HTTP 仍為 200）
 *   - 不影響 /api（仍只收 LIFF ID token）與 /webhook/line（raw body 簽章驗證）
 */
import { Writable } from 'node:stream';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { createLogger } from '../../src/logging/logger';
import { insertWithIds, queryRows } from '../bdd/support/db';
import { FixedClock, buildTestDeps } from '../bdd/support/stubs';
import {
  createWebhookHarness,
  postSigned,
  webhookBody,
  type WebhookHarness,
} from './support/webhook-harness';

const OWNER = 'U-owner';
const TOKEN = 'mcp-test-token-0123456789abcdef0123456789';
const ACCEPT = 'application/json, text/event-stream';

const ALL_TOOLS = [
  'create_category',
  'create_transaction',
  'delete_category',
  'delete_transaction',
  'get_annual_report',
  'get_monthly_report',
  'list_categories',
  'search_transactions',
  'update_transaction',
];

let harness: WebhookHarness;
let app: Express;

beforeAll(async () => {
  harness = await createWebhookHarness();
});

afterAll(async () => {
  await harness?.close();
});

beforeEach(async () => {
  await harness.reset();
  const clock = new FixedClock();
  clock.set('2026-11-12');
  app = harness.makeApp({ ownerUserId: OWNER, clock, mcpApiToken: TOKEN }).app;
  await insertWithIds(harness.prisma, 'categories', [
    { id: 1, ledger: 'personal', entry_type: 'expense', name: '餐飲', is_fallback: false },
    { id: 2, ledger: 'personal', entry_type: 'expense', name: '其他', is_fallback: true },
    { id: 3, ledger: 'personal', entry_type: 'income', name: '薪資', is_fallback: false },
    { id: 4, ledger: 'personal', entry_type: 'income', name: '其他', is_fallback: true },
    { id: 5, ledger: 'company', entry_type: 'expense', name: '文具', is_fallback: false },
    { id: 6, ledger: 'company', entry_type: 'expense', name: '其他', is_fallback: true },
  ]);
  await insertWithIds(harness.prisma, 'transactions', [
    txRow(10, 'personal', 'expense', '午餐', 120, 1, '2026-11-12', null, 'line_text'),
    txRow(11, 'personal', 'expense', '雜支', 100, 2, '2026-11-01', '買 Coffee 豆', 'line_text'),
    txRow(12, 'personal', 'income', '薪資', 50000, 3, '2026-11-05', null, 'liff_form'),
    txRow(13, 'company', 'expense', '原子筆', 30, 5, '2026-10-20', null, 'liff_form'),
    txRow(14, 'personal', 'expense', 'LUNCH box', 250, 1, '2026-10-31', null, 'line_text'),
  ]);
});

function txRow(
  id: number,
  ledger: string,
  entryType: string,
  item: string,
  amount: number,
  categoryId: number,
  occurredOn: string,
  note: string | null,
  source: string,
) {
  return {
    id,
    ledger,
    entry_type: entryType,
    item,
    amount,
    category_id: categoryId,
    occurred_on: occurredOn,
    note,
    source,
  };
}

// ---- JSON-RPC 輔助 ---------------------------------------------------------------------------

let nextId = 1;

function postMcp(target: Express, body: unknown, token: string | null = TOKEN) {
  const req = request(target)
    .post('/mcp')
    .set('Accept', ACCEPT)
    .set('Content-Type', 'application/json');
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  return req.send(JSON.stringify(body));
}

function rpc(method: string, params?: unknown) {
  return { jsonrpc: '2.0', id: nextId++, method, ...(params === undefined ? {} : { params }) };
}

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const response = await postMcp(app, rpc('tools/call', { name, arguments: args }));
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  return response.body.result as ToolResult;
}

/** 成功的工具呼叫 → 解析 JSON 內容。 */
async function callToolOk<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await callTool(name, args);
  expect(result.isError ?? false).toBe(false);
  expect(result.content[0]?.type).toBe('text');
  return JSON.parse(result.content[0]?.text ?? 'null') as T;
}

/** 失敗的工具呼叫 → 回傳錯誤文字。 */
async function callToolError(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = await callTool(name, args);
  expect(result.isError).toBe(true);
  return result.content[0]?.text ?? '';
}

async function countTransactions(): Promise<number> {
  return harness.countRows('transactions');
}

interface TransactionJson {
  id: number;
  ledger: string;
  entryType: string;
  item: string;
  amount: number;
  categoryId: number;
  categoryName: string;
  occurredOn: string;
  note: string | null;
  source: string;
}

interface SearchJson {
  totalCount: number;
  totalAmount: number;
  byEntryType: {
    expense: { count: number; amount: number };
    income: { count: number; amount: number };
  };
  byCategory: Array<{
    categoryId: number;
    categoryName: string;
    ledger: string;
    entryType: string;
    count: number;
    amount: number;
  }>;
  returnedCount: number;
  limit: number;
  truncated: boolean;
  items: TransactionJson[];
}

function initializeRequest() {
  return rpc('initialize', {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: 'vitest', version: '0.0.0' },
  });
}

const ids = (search: SearchJson) => search.items.map((item) => item.id);

// ---- 掛載與驗證 ------------------------------------------------------------------------------

describe('掛載條件與 Bearer token 驗證', () => {
  it('未設定 token → /mcp 不存在（一般 404）', async () => {
    const plain = harness.makeApp({ ownerUserId: OWNER }).app;
    const response = await postMcp(plain, rpc('tools/list'));
    expect(response.status).toBe(404);
    expect(response.body).not.toHaveProperty('result');
  });

  it.each([
    ['缺少 Authorization', null],
    ['token 錯誤（同長度）', TOKEN.replace(/.$/, 'X')],
    ['token 錯誤（長度不同）', 'short'],
    ['token 前綴相同但較長', `${TOKEN}extra`],
  ])('%s → 401 UNAUTHENTICATED，不執行工具', async (_label, token) => {
    const response = await postMcp(
      app,
      rpc('tools/call', { name: 'delete_transaction', arguments: { id: 10 } }),
      token,
    );
    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      message: expect.any(String),
      violationType: 'UNAUTHENTICATED',
    });
    expect(await countTransactions()).toBe(5);
  });

  it('非 Bearer 格式 → 401', async () => {
    const response = await request(app)
      .post('/mcp')
      .set('Accept', ACCEPT)
      .set('Authorization', `Basic ${TOKEN}`)
      .send(rpc('tools/list'));
    expect(response.status).toBe(401);
  });

  it('GET / DELETE /mcp → 405（stateless 不提供 SSE 串流與 session）', async () => {
    const get = await request(app).get('/mcp').set('Authorization', `Bearer ${TOKEN}`);
    expect(get.status).toBe(405);
    const del = await request(app).delete('/mcp').set('Authorization', `Bearer ${TOKEN}`);
    expect(del.status).toBe(405);
  });

  it('token 不會出現在請求日誌中', async () => {
    const chunks: string[] = [];
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk.toString('utf8'));
        callback();
      },
    });
    const logged = createApp({
      ...buildTestDeps({ prisma: harness.prisma, mcpApiToken: TOKEN }),
      logger: createLogger({ level: 'info', destination }),
    });
    await postMcp(logged, rpc('tools/list'));
    await postMcp(logged, rpc('tools/list'), `${TOKEN}-wrong`);
    const output = chunks.join('');
    expect(output).toContain('/mcp');
    expect(output).not.toContain(TOKEN);
  });
});

describe('不影響既有路由', () => {
  it('MCP token 不能用來存取 /api（仍只收 LIFF ID token）', async () => {
    const response = await request(app)
      .get('/api/categories?ledger=personal&entryType=expense')
      .set('Authorization', `Bearer ${TOKEN}`);
    expect(response.status).toBe(403);
  });

  it('/webhook/line 仍以 raw body 驗證簽章', async () => {
    const response = await postSigned(app, webhookBody([]));
    expect(response.status).toBe(200);
  });
});

// ---- MCP 協定 --------------------------------------------------------------------------------

describe('MCP 協定（initialize / tools/list）', () => {
  it('initialize → 回傳 serverInfo 與 tools capability，且不發 session id（stateless）', async () => {
    const response = await postMcp(
      app,
      rpc('initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'vitest', version: '0.0.0' },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers['mcp-session-id']).toBeUndefined();
    expect(response.body.result).toMatchObject({
      protocolVersion: LATEST_PROTOCOL_VERSION,
      serverInfo: { name: 'line-accounting' },
      capabilities: { tools: expect.any(Object) },
    });
    expect(response.body.result.instructions).toEqual(expect.any(String));
  });

  it('instructions 含注入時鐘的今天（Asia/Taipei）與相對日期、帳本判斷規則', async () => {
    const response = await postMcp(app, initializeRequest());
    const instructions = response.body.result.instructions as string;
    expect(instructions).toContain('今天是 2026-11-12（星期四，Asia/Taipei）');
    expect(instructions).toContain('上個月');
    expect(instructions).toContain('預設用 personal');
    expect(instructions).toContain('先向使用者確認');
  });

  it('instructions 的今天隨時鐘變動（每個請求重新計算；台北跨日以 UTC+8 為準）', async () => {
    const clock = new FixedClock();
    const other = harness.makeApp({ ownerUserId: OWNER, clock, mcpApiToken: TOKEN }).app;
    clock.set('2027-01-01');
    const first = await postMcp(other, initializeRequest());
    expect(first.body.result.instructions).toContain('今天是 2027-01-01（星期五');
    clock.set('2027-01-03');
    const second = await postMcp(other, initializeRequest());
    expect(second.body.result.instructions).toContain('今天是 2027-01-03（星期日');
  });

  it('notifications/initialized → 202', async () => {
    const response = await postMcp(app, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(response.status).toBe(202);
  });

  it('tools/list → 列出全部工具，皆有中文 description 與 object inputSchema', async () => {
    const response = await postMcp(app, rpc('tools/list'));
    expect(response.status).toBe(200);
    const tools = response.body.result.tools as Array<{
      name: string;
      description: string;
      inputSchema: { type: string; properties?: Record<string, unknown>; required?: string[] };
    }>;
    expect(tools.map((tool) => tool.name).sort()).toEqual(ALL_TOOLS);
    for (const tool of tools) {
      expect(tool.description).toMatch(/[一-鿿]/);
      expect(tool.inputSchema.type).toBe('object');
    }
    const update = tools.find((tool) => tool.name === 'update_transaction');
    expect(update?.inputSchema.required).toEqual(['id']);
    const remove = tools.find((tool) => tool.name === 'delete_transaction');
    expect(remove?.description).toContain('不可復原');
    expect(remove?.description).toContain('search_transactions');

    // 未指定帳本的規則：寫入工具寫明預設與確認；查詢工具寫明省略時的實際行為
    for (const name of ['create_transaction', 'create_category']) {
      const description = tools.find((tool) => tool.name === name)?.description ?? '';
      expect(description).toContain('預設用 personal');
      expect(description).toContain('company');
      expect(description).toContain('先向使用者確認');
    }
    const byName = (name: string) => tools.find((tool) => tool.name === name);
    expect(byName('search_transactions')?.description).toContain('同時查 personal 與 company');
    expect(byName('list_categories')?.description).toContain('兩個帳本都列');
    expect(byName('get_monthly_report')?.description).toContain('只查 personal');
    expect(byName('get_annual_report')?.description).toContain('只查 personal');

    // 金額邊界與 byCategory 說明
    const search = byName('search_transactions');
    expect(search?.description).toContain('byCategory');
    expect(search?.description).toContain('minAmount = N + 1');
    const props = search?.inputSchema.properties as Record<string, { description?: string }>;
    expect(props.minAmount?.description).toContain('N + 1');
    expect(props.maxAmount?.description).toContain('N - 1');
  });

  it('不存在的工具 → isError', async () => {
    const message = await callToolError('drop_database');
    expect(message).toContain('drop_database');
  });

  it('參數不符合 schema → isError，不寫入', async () => {
    const message = await callToolError('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '午餐',
      amount: -5,
      categoryId: 1,
    });
    expect(message).toMatch(/amount/);
    expect(await countTransactions()).toBe(5);
  });
});

// ---- 唯讀工具 --------------------------------------------------------------------------------

describe('list_categories', () => {
  it('無篩選 → 全部分類（同組「其他」排最後）', async () => {
    const { items } = await callToolOk<{ items: Array<{ id: number; isFallback: boolean }> }>(
      'list_categories',
    );
    // 依 personal→company、expense→income 分組輸出
    expect(items.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('依 ledger、entryType 篩選', async () => {
    const { items } = await callToolOk<{ items: Array<Record<string, unknown>> }>(
      'list_categories',
      { ledger: 'personal', entryType: 'expense' },
    );
    expect(items).toEqual([
      { id: 1, ledger: 'personal', entryType: 'expense', name: '餐飲', isFallback: false },
      { id: 2, ledger: 'personal', entryType: 'expense', name: '其他', isFallback: true },
    ]);
  });

  it('只給 ledger → 該帳本的支出與收入分類', async () => {
    const { items } = await callToolOk<{ items: Array<{ id: number }> }>('list_categories', {
      ledger: 'company',
    });
    expect(items.map((c) => c.id)).toEqual([5, 6]);
  });
});

describe('search_transactions', () => {
  it('無條件 → 全部紀錄，日期新到舊，含統計', async () => {
    const result = await callToolOk<SearchJson>('search_transactions');
    expect(ids(result)).toEqual([10, 12, 11, 14, 13]);
    expect(result).toMatchObject({
      totalCount: 5,
      totalAmount: 120 + 100 + 50000 + 30 + 250,
      byEntryType: {
        expense: { count: 4, amount: 500 },
        income: { count: 1, amount: 50000 },
      },
      returnedCount: 5,
      limit: 50,
      truncated: false,
    });
    expect(result.items[0]).toEqual({
      id: 10,
      ledger: 'personal',
      entryType: 'expense',
      item: '午餐',
      amount: 120,
      categoryId: 1,
      categoryName: '餐飲',
      occurredOn: '2026-11-12',
      note: null,
      source: 'line_text',
    });
  });

  it('byCategory：跨帳本、多分類，依金額由大到小', async () => {
    const result = await callToolOk<SearchJson>('search_transactions');
    expect(result.byCategory).toEqual([
      {
        categoryId: 3,
        categoryName: '薪資',
        ledger: 'personal',
        entryType: 'income',
        count: 1,
        amount: 50000,
      },
      {
        categoryId: 1,
        categoryName: '餐飲',
        ledger: 'personal',
        entryType: 'expense',
        count: 2,
        amount: 370,
      },
      {
        categoryId: 2,
        categoryName: '其他',
        ledger: 'personal',
        entryType: 'expense',
        count: 1,
        amount: 100,
      },
      {
        categoryId: 5,
        categoryName: '文具',
        ledger: 'company',
        entryType: 'expense',
        count: 1,
        amount: 30,
      },
    ]);
  });

  it('byCategory：依期間與收支篩選（自訂期間的分類支出）', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', {
      from: '2026-10-01',
      to: '2026-10-31',
      entryType: 'expense',
    });
    expect(result.byCategory.map((c) => [c.categoryId, c.ledger, c.count, c.amount])).toEqual([
      [1, 'personal', 1, 250],
      [5, 'company', 1, 30],
    ]);
  });

  it('byCategory：items 被 limit 截斷時統計仍完整', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(result.byCategory.map((c) => [c.categoryId, c.count, c.amount])).toEqual([
      [3, 1, 50000],
      [1, 2, 370],
      [2, 1, 100],
      [5, 1, 30],
    ]);
    expect(result.byCategory.reduce((sum, c) => sum + c.count, 0)).toBe(result.totalCount);
    expect(result.byCategory.reduce((sum, c) => sum + c.amount, 0)).toBe(result.totalAmount);
  });

  it('沒有符合的紀錄 → byCategory 為空陣列', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { categoryId: 4 });
    expect(result.byCategory).toEqual([]);
  });

  it('from / to 含頭尾', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', {
      from: '2026-11-01',
      to: '2026-11-05',
    });
    expect(ids(result)).toEqual([12, 11]);
  });

  it('只給 to（含當天）', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { to: '2026-10-31' });
    expect(ids(result)).toEqual([14, 13]);
  });

  it('ledger + entryType', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', {
      ledger: 'personal',
      entryType: 'expense',
    });
    expect(ids(result)).toEqual([10, 11, 14]);
    expect(result.totalAmount).toBe(470);
  });

  it('source 篩選：查出 AI（mcp）新增的紀錄', async () => {
    const created = await callToolOk<TransactionJson>('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '便當',
      amount: 95,
      categoryId: 1,
    });
    const viaMcp = await callToolOk<SearchJson>('search_transactions', { source: 'mcp' });
    expect(ids(viaMcp)).toEqual([created.id]);
    expect(viaMcp.items[0]?.source).toBe('mcp');
    const viaLiff = await callToolOk<SearchJson>('search_transactions', { source: 'liff_form' });
    expect(ids(viaLiff)).toEqual([12, 13]);
    const viaLine = await callToolOk<SearchJson>('search_transactions', { source: 'line_text' });
    expect(viaLine.totalCount).toBe(3);
  });

  it('不合法的 source → isError', async () => {
    await callToolError('search_transactions', { source: 'manual' });
  });

  it('categoryId', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { categoryId: 1 });
    expect(ids(result)).toEqual([10, 14]);
  });

  it('keyword 不分大小寫比對 item', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { keyword: 'lunch' });
    expect(ids(result)).toEqual([14]);
  });

  it('keyword 也比對 note', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { keyword: 'COFFEE' });
    expect(ids(result)).toEqual([11]);
  });

  it.each(['%', '_', '\\'])('keyword 中的 LIKE 特殊字元 %s 視為一般字元', async (keyword) => {
    const result = await callToolOk<SearchJson>('search_transactions', { keyword });
    expect(result.totalCount).toBe(0);
  });

  it('keyword 含 % 時比對字面文字', async () => {
    await insertWithIds(harness.prisma, 'transactions', [
      txRow(15, 'personal', 'expense', '折扣 20%', 80, 1, '2026-11-03', null, 'line_text'),
    ]);
    const result = await callToolOk<SearchJson>('search_transactions', { keyword: '20%' });
    expect(ids(result)).toEqual([15]);
  });

  it('minAmount / maxAmount 含頭尾', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', {
      minAmount: 100,
      maxAmount: 250,
    });
    expect(ids(result)).toEqual([10, 11, 14]);
  });

  it('limit 截斷 items，但總筆數與加總以完整條件計算', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', {
      entryType: 'expense',
      limit: 2,
    });
    expect(ids(result)).toEqual([10, 11]);
    expect(result).toMatchObject({
      totalCount: 4,
      totalAmount: 500,
      returnedCount: 2,
      limit: 2,
      truncated: true,
    });
  });

  it('沒有符合的紀錄 → 空陣列與 0', async () => {
    const result = await callToolOk<SearchJson>('search_transactions', { keyword: '不存在的東西' });
    expect(result).toMatchObject({ items: [], totalCount: 0, totalAmount: 0, truncated: false });
  });

  it('from 晚於 to → isError INVALID_ARGUMENT', async () => {
    const message = await callToolError('search_transactions', {
      from: '2026-11-30',
      to: '2026-11-01',
    });
    expect(message).toContain('INVALID_ARGUMENT');
  });

  it('minAmount 大於 maxAmount → isError INVALID_ARGUMENT', async () => {
    const message = await callToolError('search_transactions', { minAmount: 500, maxAmount: 1 });
    expect(message).toContain('INVALID_ARGUMENT');
  });

  it('日曆上不存在的日期 → isError', async () => {
    await callToolError('search_transactions', { from: '2026-02-30' });
  });

  it('limit 超過上限 → isError', async () => {
    await callToolError('search_transactions', { limit: 201 });
  });
});

describe('get_monthly_report / get_annual_report', () => {
  it('月度統計：省略參數 = 本月個人帳', async () => {
    const report = await callToolOk('get_monthly_report');
    expect(report).toMatchObject({
      ledger: 'personal',
      month: '2026-11',
      incomeTotal: 50000,
      expenseTotal: 220,
      balance: 49780,
    });
    expect(report.expenseByCategory).toEqual([
      expect.objectContaining({ categoryId: 1, categoryName: '餐飲', amount: 120 }),
      expect.objectContaining({ categoryId: 2, categoryName: '其他', amount: 100 }),
    ]);
  });

  it('月度統計：指定帳本與月份', async () => {
    const report = await callToolOk('get_monthly_report', { ledger: 'company', month: '2026-10' });
    expect(report).toMatchObject({ ledger: 'company', month: '2026-10', expenseTotal: 30 });
  });

  it('年度統計：省略 year = 今年', async () => {
    const report = await callToolOk<{
      year: number;
      expenseTotal: number;
      incomeTotal: number;
      months: Array<{ month: string; expenseTotal: number }>;
    }>('get_annual_report', { ledger: 'personal' });
    expect(report).toMatchObject({ year: 2026, incomeTotal: 50000, expenseTotal: 470 });
    expect(report.months).toHaveLength(12);
    expect(report.months[9]).toMatchObject({ month: '2026-10', expenseTotal: 250 });
  });
});

// ---- 寫入工具 --------------------------------------------------------------------------------

describe('create_transaction', () => {
  it('省略日期 = 今天（Asia/Taipei），source = mcp', async () => {
    const created = await callToolOk<TransactionJson>('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '  晚餐  ',
      amount: 300,
      categoryId: 1,
      note: '',
    });
    expect(created).toMatchObject({
      ledger: 'personal',
      entryType: 'expense',
      item: '晚餐',
      amount: 300,
      categoryId: 1,
      categoryName: '餐飲',
      occurredOn: '2026-11-12',
      note: null,
      source: 'mcp',
    });
    expect(await countTransactions()).toBe(6);
    const rows = await queryRows<{ source: string }>(
      harness.prisma,
      `SELECT source::text AS source FROM transactions WHERE id = ${created.id}`,
    );
    expect(rows[0]?.source).toBe('mcp');
  });

  it('同一個 app 內：LIFF 表單新增仍為 liff_form，MCP 新增為 mcp', async () => {
    const body = {
      ledger: 'personal',
      entryType: 'expense',
      item: '表單午餐',
      amount: 100,
      categoryId: 1,
      occurredOn: '2026-11-10',
      note: null,
    };
    const liff = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${OWNER}`)
      .send(body);
    expect(liff.status).toBe(201);
    expect(liff.body.source).toBe('liff_form');
    const viaMcp = await callToolOk<TransactionJson>('create_transaction', {
      ...body,
      item: 'AI 午餐',
    });
    expect(viaMcp.source).toBe('mcp');
  });

  it('MCP 新增的紀錄以 update_transaction 修改後 source 仍為 mcp', async () => {
    const created = await callToolOk<TransactionJson>('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '咖啡',
      amount: 60,
      categoryId: 1,
    });
    const { after } = await callToolOk<{ after: TransactionJson }>('update_transaction', {
      id: created.id,
      amount: 65,
    });
    expect(after).toMatchObject({ amount: 65, source: 'mcp' });
  });

  it('指定日期與備註', async () => {
    const created = await callToolOk<TransactionJson>('create_transaction', {
      ledger: 'personal',
      entryType: 'income',
      item: '獎金',
      amount: 1000,
      categoryId: 3,
      occurredOn: '2026-10-01',
      note: '年終',
    });
    expect(created).toMatchObject({ occurredOn: '2026-10-01', note: '年終' });
  });

  it('分類與帳本 / 收支不一致 → isError CATEGORY_MISMATCH，不寫入', async () => {
    const message = await callToolError('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '原子筆',
      amount: 10,
      categoryId: 5,
    });
    expect(message).toContain('CATEGORY_MISMATCH');
    expect(message).toContain('分類不屬於所選帳本與收支');
    expect(await countTransactions()).toBe(5);
  });

  it('分類不存在 → isError NOT_FOUND', async () => {
    const message = await callToolError('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '午餐',
      amount: 10,
      categoryId: 999,
    });
    expect(message).toContain('NOT_FOUND');
  });
});

describe('update_transaction', () => {
  it('部分更新：只改金額，其他欄位不變；回傳 before / after', async () => {
    const result = await callToolOk<{ before: TransactionJson; after: TransactionJson }>(
      'update_transaction',
      { id: 11, amount: 180 },
    );
    expect(result.before).toMatchObject({ id: 11, amount: 100, note: '買 Coffee 豆' });
    expect(result.after).toEqual({ ...result.before, amount: 180 });
    const rows = await queryRows<{ amount: number; note: string | null; source: string }>(
      harness.prisma,
      'SELECT amount, note, source::text AS source FROM transactions WHERE id = 11',
    );
    expect(rows[0]).toEqual({ amount: 180, note: '買 Coffee 豆', source: 'line_text' });
  });

  it('note: null → 清除備註；改分類與日期', async () => {
    const { after } = await callToolOk<{ after: TransactionJson }>('update_transaction', {
      id: 11,
      note: null,
      categoryId: 1,
      occurredOn: '2026-11-02',
    });
    expect(after).toMatchObject({
      note: null,
      categoryId: 1,
      categoryName: '餐飲',
      occurredOn: '2026-11-02',
      item: '雜支',
    });
  });

  it('改帳本但沿用舊分類 → isError CATEGORY_MISMATCH，不寫入', async () => {
    const message = await callToolError('update_transaction', { id: 10, ledger: 'company' });
    expect(message).toContain('CATEGORY_MISMATCH');
    const rows = await queryRows<{ ledger: string }>(
      harness.prisma,
      'SELECT ledger::text AS ledger FROM transactions WHERE id = 10',
    );
    expect(rows[0]?.ledger).toBe('personal');
  });

  it('改帳本並同時給新分類 → 成功', async () => {
    const { after } = await callToolOk<{ after: TransactionJson }>('update_transaction', {
      id: 10,
      ledger: 'company',
      categoryId: 5,
    });
    expect(after).toMatchObject({ ledger: 'company', categoryId: 5, categoryName: '文具' });
  });

  it('紀錄不存在 → isError NOT_FOUND', async () => {
    const message = await callToolError('update_transaction', { id: 9999, amount: 1 });
    expect(message).toContain('NOT_FOUND');
    expect(message).toContain('記帳紀錄不存在');
  });
});

describe('delete_transaction', () => {
  it('回傳被刪除那筆的內容，並真的刪除', async () => {
    const { deleted } = await callToolOk<{ deleted: TransactionJson }>('delete_transaction', {
      id: 12,
    });
    expect(deleted).toMatchObject({ id: 12, item: '薪資', amount: 50000, categoryName: '薪資' });
    expect(await countTransactions()).toBe(4);
  });

  it('重複刪除 → isError NOT_FOUND', async () => {
    await callToolOk('delete_transaction', { id: 12 });
    const message = await callToolError('delete_transaction', { id: 12 });
    expect(message).toContain('NOT_FOUND');
  });
});

describe('create_category / delete_category', () => {
  it('新增分類 → 回傳含 id；可用於記帳', async () => {
    const created = await callToolOk<{ id: number; name: string; isFallback: boolean }>(
      'create_category',
      { ledger: 'personal', entryType: 'expense', name: ' 交通 ' },
    );
    expect(created).toMatchObject({ name: '交通', isFallback: false });
    await callToolOk('create_transaction', {
      ledger: 'personal',
      entryType: 'expense',
      item: '捷運',
      amount: 25,
      categoryId: created.id,
    });
  });

  it('同名分類 → isError DUPLICATE_NAME', async () => {
    const message = await callToolError('create_category', {
      ledger: 'personal',
      entryType: 'expense',
      name: '餐飲',
    });
    expect(message).toContain('DUPLICATE_NAME');
  });

  it('刪除分類 → 紀錄改歸「其他」', async () => {
    const result = await callToolOk('delete_category', { id: 1 });
    expect(result).toEqual({ deleted: true, id: 1 });
    const rows = await queryRows<{ id: number; category_id: number }>(
      harness.prisma,
      'SELECT id, category_id FROM transactions WHERE id IN (10, 14) ORDER BY id',
    );
    expect(rows).toEqual([
      { id: 10, category_id: 2 },
      { id: 14, category_id: 2 },
    ]);
  });

  it('「其他」分類不可刪 → isError FALLBACK_CATEGORY_UNDELETABLE', async () => {
    const message = await callToolError('delete_category', { id: 2 });
    expect(message).toContain('FALLBACK_CATEGORY_UNDELETABLE');
  });

  it('分類不存在 → isError NOT_FOUND', async () => {
    const message = await callToolError('delete_category', { id: 999 });
    expect(message).toContain('NOT_FOUND');
  });
});
