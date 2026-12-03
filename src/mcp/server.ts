/**
 * 建立註冊好全部記帳工具的 McpServer。stateless 模式下每個 HTTP 請求各建一個（工具註冊成本很低），
 * 因此 instructions 可以帶入「今天」（依注入的 clock，Asia/Taipei），讓 agent 正確換算相對日期。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { todayInTaipei, weekdayLabel } from '../domain/date-utils';
import { LEDGER_WRITE_RULE } from './guidance';
import { registerCategoryTools } from './tools/category-tools';
import type { McpToolDeps } from './tools/deps';
import { registerReportTools } from './tools/report-tools';
import { registerTransactionTools } from './tools/transaction-tools';

export const MCP_SERVER_NAME = 'line-accounting';
export const MCP_SERVER_VERSION = '0.1.0';

/** server instructions（today 為 Asia/Taipei 的 'YYYY-MM-DD'）。 */
export function buildInstructions(today: string): string {
  return [
    'LINE 記帳服務（單一使用者）的資料存取工具。金額為新台幣正整數，日期為 Asia/Taipei 的 YYYY-MM-DD。',
    `今天是 ${today}（星期${weekdayLabel(today)}，Asia/Taipei）。「今天、昨天、上週、這個月、上個月、近三個月」等相對日期一律以此日期為準換算，不要用你自己的系統時間。`,
    '帳本分 personal（個人）與 company（公司），收支分 expense（支出）與 income（收入），分類隸屬於「帳本 × 收支」。',
    LEDGER_WRITE_RULE,
    '查詢時省略 ledger 的行為：search_transactions、list_categories 會同時查兩個帳本；get_monthly_report、get_annual_report 只查 personal。',
    '查詢用 search_transactions（自訂期間的分類統計看 byCategory）/ get_monthly_report / get_annual_report；需要分類 id 時用 list_categories。',
    '修改或刪除前務必先用 search_transactions 確認目標 id；delete_transaction 不可復原。',
  ].join('\n');
}

export function createMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
    { instructions: buildInstructions(todayInTaipei(deps.clock.now())) },
  );
  registerCategoryTools(server, deps);
  registerTransactionTools(server, deps);
  registerReportTools(server, deps);
  return server;
}
