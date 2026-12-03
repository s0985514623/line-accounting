/**
 * MCP 工具結果的共用包裝：
 *  - 成功 → 單一 text content（JSON，縮排 2）
 *  - DomainError → isError: true，訊息為可讀中文（附 violationType 供 agent 判斷）
 *  - 其他例外 → log error，isError: true「系統錯誤」（不洩漏內部細節；不讓 HTTP 層回 500）
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Logger } from 'pino';
import { isDomainError } from '../domain/errors';
import { INTERNAL_ERROR_MESSAGE } from '../http/middleware/error-handler';

export function jsonResult(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

export function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/** 執行工具本體並轉成 CallToolResult。 */
export async function runTool(
  logger: Logger,
  toolName: string,
  body: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    return jsonResult(await body());
  } catch (error) {
    if (isDomainError(error)) {
      return errorResult(`${error.message}（${error.violationType}）`);
    }
    logger.error({ err: error, tool: toolName }, 'mcp tool failed');
    return errorResult(INTERNAL_ERROR_MESSAGE);
  }
}
