/**
 * 統計相關 MCP 工具：get_monthly_report、get_annual_report（重用 ReportService，與 LIFF 統計頁同一套計算）。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolveSummaryMonth, todayInTaipei } from '../../domain/date-utils';
import type { Ledger } from '../../domain/enums';
import { toAnnualReportDto, toMonthlyReportDto } from '../../http/mappers';
import { LedgerInput, MonthInput, YearInput } from '../schemas';
import { runTool } from '../tool-result';
import type { McpToolDeps } from './deps';

const DEFAULT_LEDGER: Ledger = 'personal';

export function registerReportTools(server: McpServer, deps: McpToolDeps): void {
  server.registerTool(
    'get_monthly_report',
    {
      title: '月度統計',
      description: [
        '取得某帳本某月份的收支統計：收入合計、支出合計、結餘，以及各分類的金額與佔比（百分比，小數一位）。',
        '參數皆選填：ledger（省略 = 只查 personal 個人帳，不含公司帳）、month（YYYY-MM，省略 = 本月，Asia/Taipei）。',
        '使用者沒指定帳本卻想看整體狀況時，請 personal 與 company 各呼叫一次。',
        '非整月的自訂期間（例：近三個月）請改用 search_transactions 的 byCategory。',
      ].join('\n'),
      inputSchema: {
        ledger: LedgerInput.optional(),
        month: MonthInput.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ ledger, month }) =>
      runTool(deps.logger, 'get_monthly_report', async () => {
        const resolvedMonth = month ?? resolveSummaryMonth('this_month', deps.clock.now());
        const report = await deps.reports.getMonthlyReport(ledger ?? DEFAULT_LEDGER, resolvedMonth);
        return toMonthlyReportDto(report);
      }),
  );

  server.registerTool(
    'get_annual_report',
    {
      title: '年度統計',
      description: [
        '取得某帳本某年度的收支統計：全年收入、支出、結餘，各分類金額與佔比（含 1–12 月逐月金額 monthlyAmounts，',
        'index 0 = 1 月），以及 months 陣列（每月收入、支出、結餘）。',
        '參數皆選填：ledger（省略 = 只查 personal 個人帳，不含公司帳；要看公司帳請傳 company）、year（西元年，省略 = 今年，Asia/Taipei）。',
      ].join('\n'),
      inputSchema: {
        ledger: LedgerInput.optional(),
        year: YearInput.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ ledger, year }) =>
      runTool(deps.logger, 'get_annual_report', async () => {
        const resolvedYear = year ?? Number(todayInTaipei(deps.clock.now()).slice(0, 4));
        const report = await deps.reports.getAnnualReport(ledger ?? DEFAULT_LEDGER, resolvedYear);
        return toAnnualReportDto(report);
      }),
  );
}
