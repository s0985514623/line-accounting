/**
 * /mcp 的 Bearer token 驗證 middleware。
 *
 *  - 無 Authorization / 非 `Bearer <token>` / token 不符 → 401 { message, violationType: 'UNAUTHENTICATED' }
 *  - 比對方式：兩邊先各自取 SHA-256 再以 crypto.timingSafeEqual 比較，
 *    摘要長度固定，因此 token 長度不同也不會提早結束、不洩漏長度資訊。
 *  - 不記錄 token 本身（Authorization header 另由 logger 的 redact 遮蔽）。
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import { extractBearerToken } from '../http/middleware/liff-auth';

const UNAUTHENTICATED_BODY = Object.freeze({
  message: 'MCP token 無效或缺少',
  violationType: 'UNAUTHENTICATED',
});

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export interface McpAuthDeps {
  token: string;
  logger: Logger;
}

export function createMcpAuth(deps: McpAuthDeps): RequestHandler {
  const expectedDigest = sha256(deps.token);
  return (req, res, next) => {
    const provided = extractBearerToken(req.headers.authorization);
    if (provided === null || !timingSafeEqual(sha256(provided), expectedDigest)) {
      deps.logger.warn('mcp-auth: invalid or missing bearer token');
      res.status(401).json(UNAUTHENTICATED_BODY);
      return;
    }
    next();
  };
}
