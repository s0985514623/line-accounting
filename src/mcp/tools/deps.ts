/**
 * MCP 工具的依賴（由 createApp 建立的 service 注入，與 LIFF API 共用同一組實例）。
 */
import type { Logger } from 'pino';
import type { Clock } from '../../ports/clock';
import type { CategoryService } from '../../services/category-service';
import type { ReportService } from '../../services/report-service';
import type { TransactionService } from '../../services/transaction-service';

export interface McpToolDeps {
  categories: CategoryService;
  transactions: TransactionService;
  reports: ReportService;
  /** 決定「今天 / 本月 / 今年」（Asia/Taipei） */
  clock: Clock;
  logger: Logger;
}
