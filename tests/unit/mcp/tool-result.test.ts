/**
 * 單元測試：MCP 工具結果包裝（src/mcp/tool-result.ts）
 *   - 成功 → JSON text content
 *   - DomainError → isError + 中文訊息與 violationType
 *   - 其他例外 → isError「系統錯誤」，不洩漏內部訊息，並 log error
 */
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from 'pino';
import { DomainError } from '../../../src/domain/errors';
import { runTool } from '../../../src/mcp/tool-result';

function fakeLogger() {
  const error = vi.fn();
  return { error, logger: { error } as unknown as Logger };
}

describe('runTool', () => {
  it('成功 → 單一 text content，內容為 JSON', async () => {
    const { logger } = fakeLogger();
    const result = await runTool(logger, 't', async () => ({ a: 1, b: '中文' }));
    expect(result.isError).toBeUndefined();
    expect(result.content).toEqual([
      { type: 'text', text: JSON.stringify({ a: 1, b: '中文' }, null, 2) },
    ]);
  });

  it('DomainError → isError，訊息含中文說明與 violationType，不 log', async () => {
    const { logger, error } = fakeLogger();
    const result = await runTool(logger, 't', async () => {
      throw new DomainError('CATEGORY_MISMATCH', '分類不屬於所選帳本與收支');
    });
    expect(result).toEqual({
      content: [{ type: 'text', text: '分類不屬於所選帳本與收支（CATEGORY_MISMATCH）' }],
      isError: true,
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('非預期例外 → isError「系統錯誤」，不回傳內部訊息，並 log', async () => {
    const { logger, error } = fakeLogger();
    const result = await runTool(logger, 'search_transactions', async () => {
      throw new Error('connection refused: postgres://user:secret@db');
    });
    expect(result).toEqual({ content: [{ type: 'text', text: '系統錯誤' }], isError: true });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'search_transactions' }),
      'mcp tool failed',
    );
  });
});
