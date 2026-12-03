/**
 * 遠端 MCP 端點（Streamable HTTP，stateless）：
 *
 *  POST   /mcp  → Bearer token 驗證 → JSON body 解析 → 每個請求新建 McpServer + transport 處理
 *  GET    /mcp  → 405（stateless 不提供 server → client 的 SSE 串流）
 *  DELETE /mcp  → 405（沒有 session 可關閉）
 *
 * - 驗證失敗不解析 body、不碰資料（與 /api 的 liff-auth 相同原則）。
 * - JSON parser 只掛在 /mcp，不影響 /webhook/line 需要的 raw body。
 * - 本 router 只在設定了 MCP_API_TOKEN 時由 createApp 掛載；未設定時 /mcp 為一般 404。
 */
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express, { Router, type RequestHandler } from 'express';
import { asyncHandler } from '../http/async-handler';
import { createMcpAuth } from './auth';
import { createMcpServer } from './server';
import type { McpToolDeps } from './tools/deps';

export const MCP_PATH = '/mcp';
/** 工具參數都很小；與 /api 相同的量級即可。 */
const JSON_BODY_LIMIT = '64kb';

export interface McpRouterDeps extends McpToolDeps {
  token: string;
}

/** JSON-RPC 錯誤回應（id 未知時為 null）。 */
function jsonRpcError(code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id: null };
}

const methodNotAllowed: RequestHandler = (_req, res) => {
  res.status(405).set('Allow', 'POST').json(jsonRpcError(-32000, 'Method not allowed.'));
};

export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();
  const { token, ...toolDeps } = deps;

  router.use(MCP_PATH, createMcpAuth({ token, logger: deps.logger }));

  router.post(
    MCP_PATH,
    express.json({ limit: JSON_BODY_LIMIT }),
    asyncHandler(async (req, res) => {
      const server = createMcpServer(toolDeps);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    }),
  );

  router.get(MCP_PATH, methodNotAllowed);
  router.delete(MCP_PATH, methodNotAllowed);

  return router;
}
