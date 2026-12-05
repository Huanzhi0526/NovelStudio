import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { BOOK_MCP_TOOLS, executeBookMcpTool, type ToolExecutionContext } from "./mcp-tools";

const MAX_BODY_BYTES = 512 * 1024;

export interface McpTokenGrant {
  token: string;
  revoked: boolean;
  getContext: () => ToolExecutionContext;
  getSignal?: () => AbortSignal | undefined;
}

export interface McpHttpServerOptions {
  getContext: () => ToolExecutionContext;
  getSignal?: () => AbortSignal | undefined;
  requireExplicitGrants?: boolean;
  onToolActivity?: (phase: "start" | "done" | "error", name: string, args: Record<string, unknown>, detail?: string) => void;
  onToolsListed?: () => void;
}

function isAuthorized(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || typeof authHeader !== "string") return false;
  const expected = `Bearer ${expectedToken}`;
  const actualBuf = Buffer.from(authHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw new Error("MCP 请求体超过大小限制");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/**
 * Local loopback HTTP MCP server (`127.0.0.1:0`) secured with timingSafeEqual Bearer token auth.
 */
export class McpHttpServer {
  readonly token: string;
  private readonly options: McpHttpServerOptions;
  private readonly grants = new Map<string, McpTokenGrant>();
  private server: Server | null = null;
  private startPromise: Promise<{ port: number; url: string; token: string }> | null = null;
  private boundPort: number | null = null;
  toolsReady = false;

  constructor(options: McpHttpServerOptions, token = randomUUID()) {
    this.options = options;
    this.token = token;
    if (!options.requireExplicitGrants) {
      this.grants.set(token, {
        token,
        revoked: false,
        getContext: options.getContext,
        getSignal: options.getSignal
      });
    }
  }

  issueGrant(params: {
    getContext: () => ToolExecutionContext;
    getSignal?: () => AbortSignal | undefined;
  }): { token: string; revoke: () => void } {
    const token = randomBytes(32).toString("hex");
    const grant: McpTokenGrant = {
      token,
      revoked: false,
      getContext: params.getContext,
      getSignal: params.getSignal
    };
    this.grants.set(token, grant);
    return {
      token,
      revoke: () => {
        grant.revoked = true;
        this.grants.delete(token);
      }
    };
  }

  revokeAllGrants(): void {
    for (const grant of this.grants.values()) {
      grant.revoked = true;
    }
    this.grants.clear();
  }

  private authenticateGrant(authHeader: string | undefined): McpTokenGrant | null {
    if (!authHeader || typeof authHeader !== "string") return null;
    let matched: McpTokenGrant | null = null;
    for (const grant of this.grants.values()) {
      if (!grant.revoked && isAuthorized(authHeader, grant.token)) {
        matched = grant;
      }
    }
    return matched;
  }

  get port(): number | null {
    return this.boundPort;
  }

  get url(): string | null {
    return this.boundPort ? `http://127.0.0.1:${this.boundPort}` : null;
  }

  async start(): Promise<{ port: number; url: string; token: string }> {
    if (this.server && this.boundPort) {
      return { port: this.boundPort, url: `http://127.0.0.1:${this.boundPort}`, token: this.token };
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    const pending = (async () => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      this.server = server;

      try {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => {
            server.off("error", onError);
            server.off("listening", onListening);
          };
          const onError = (err: Error) => {
            cleanup();
            reject(err);
          };
          const onListening = () => {
            cleanup();
            const addr = server.address() as AddressInfo | null;
            this.boundPort = addr?.port ?? null;
            resolve();
          };
          server.once("error", onError);
          server.once("listening", onListening);
          server.listen(0, "127.0.0.1");
        });
      } catch (err) {
        if (this.server === server) {
          this.server = null;
          this.boundPort = null;
        }
        try {
          server.close();
        } catch {
          // ignore close failure on bind error
        }
        throw err;
      }

      if (!this.boundPort) {
        throw new Error("MCP HTTP Server 启动失败，未能分配回环端口");
      }
      return { port: this.boundPort, url: `http://127.0.0.1:${this.boundPort}`, token: this.token };
    })().finally(() => {
      if (this.startPromise === pending) {
        this.startPromise = null;
      }
    });

    this.startPromise = pending;
    return pending;
  }

  async close(): Promise<void> {
    this.revokeAllGrants();
    const server = this.server;
    this.server = null;
    this.boundPort = null;
    this.toolsReady = false;
    if (!server) return;

    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("Content-Type", "application/json; charset=utf-8");

    const grant = this.authenticateGrant(req.headers.authorization);
    if (!grant) {
      res.writeHead(401).end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    let id: unknown = null;
    try {
      const raw = await readRequestBody(req);
      if (grant.revoked) {
        res.writeHead(401).end(JSON.stringify({ error: "Token Revoked" }));
        return;
      }
      const msg = JSON.parse(raw) as Record<string, unknown>;
      id = msg.id ?? null;
      const method = typeof msg.method === "string" ? msg.method : "";

      if (method === "notifications/initialized" || id === null || id === undefined) {
        res.writeHead(202).end();
        return;
      }

      let result: unknown;
      if (method === "initialize") {
        result = {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "novel-studio", version: "1.0.0" }
        };
      } else if (method === "ping") {
        result = {};
      } else if (method === "tools/list") {
        this.toolsReady = true;
        this.options.onToolsListed?.();
        result = { tools: BOOK_MCP_TOOLS };
      } else if (method === "tools/call") {
        if (grant.revoked) {
          res.writeHead(401).end(JSON.stringify({ error: "Token Revoked" }));
          return;
        }
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs =
          params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};
        this.options.onToolActivity?.("start", toolName, toolArgs);
        try {
          const ctx = grant.getContext();
          if (grant.revoked) {
            throw new Error("当前回合 MCP 凭据已失效");
          }
          const value = await executeBookMcpTool(
            ctx,
            toolName,
            toolArgs,
            grant.getSignal?.()
          );
          this.options.onToolActivity?.("done", toolName, toolArgs);
          result = { content: [{ type: "text", text: JSON.stringify(value) }] };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const code =
            err && typeof err === "object" && "code" in err && typeof err.code === "string"
              ? err.code
              : undefined;
          this.options.onToolActivity?.("error", toolName, toolArgs, message);
          result = {
            isError: true,
            content: [
              {
                type: "text",
                text: code ? `[${code}] ${message}` : message
              }
            ]
          };
        }
      } else {
        res.writeHead(200).end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Unsupported MCP method: ${method}` }
          })
        );
        return;
      }

      res.writeHead(200).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (err) {
      res.writeHead(400).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err)
          }
        })
      );
    }
  }
}
