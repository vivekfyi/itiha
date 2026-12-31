import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createItihaMcpServer } from '../mcp/server.js';

export async function runMcpStdio(repoRoot: string): Promise<void> {
  // Stdout hygiene invariant: NEVER log to stdout in stdio MCP mode.
  const handle = await serveStdio(
    () => {
      const ctx = createItihaMcpServer(repoRoot);
      return ctx.server;
    },
    {
      onerror: (err) => {
        process.stderr.write(`[itiha mcp] ${err.message}\n`);
      },
    },
  );

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export async function runMcpHttp(opts: {
  repoRoot: string;
  host?: string;
  port?: number;
  token?: string;
}): Promise<{ url: string; token: string; close: () => Promise<void> }> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4322;
  const token = opts.token === 'auto' ? randomBytes(24).toString('base64url') : (opts.token ?? '');

  const fetchHandler = createMcpHandler(() => createItihaMcpServer(opts.repoRoot).server);
  const nodeHandler = toNodeHandler(fetchHandler);

  const httpServer = createServer((req, res) => {
    if (token) {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${token}`) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
    }
    void nodeHandler(req, res);
  });

  await new Promise<void>((resolve) => httpServer.listen(port, host, resolve));
  const url = `http://${host}:${port}/mcp`;
  process.stderr.write(`[itiha mcp] Streamable HTTP listening at ${url}\n`);
  if (token) {
    process.stderr.write(`[itiha mcp] Bearer token: ${token}\n`);
  }
  return {
    url,
    token,
    close: () =>
      new Promise<void>((resolve, reject) =>
        httpServer.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
