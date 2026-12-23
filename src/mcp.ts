import * as vscode from 'vscode';
import { assertHttpServiceUrl } from './httpUrl';
import { McpServerConfig, McpToolDefinition } from './types';

const modernProtocolVersion = '2026-07-28';
const legacyProtocolVersion = '2025-11-25';
const clientInfo = { name: 'superintelligence-coding', version: '0.1.0' };

function headerValue(value: string): string {
  if (/^[\x20-\x7e]+$/.test(value) && !(value.startsWith('=?base64?') && value.endsWith('?='))) return value;
  return `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export function isModernMcpProtocolError(error: unknown): boolean {
  const text = String(error);
  return /UnsupportedProtocolVersionError/i.test(text)
    || /"code"\s*:\s*-32022/.test(text)
    || /failed \(-32022\)/.test(text)
    || /returned HTTP 400:[\s\S]*-32022/.test(text);
}

function legacyServerError(error: unknown): boolean {
  if (isModernMcpProtocolError(error)) return false;
  const text = String(error);
  return /returned HTTP (400|404|405):/.test(text)
    || /MCP server\/[\w/.-]* failed \((-32601|-32600|-32602|-32000)\)/.test(text)
    || /not initialized/i.test(text);
}

function mapTool(tool: McpToolDefinition): McpToolDefinition {
  return {
    name: tool.name.slice(0, 200),
    description: typeof tool.description === 'string' ? tool.description.slice(0, 4000) : undefined,
    inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
      ? JSON.stringify(tool.inputSchema).length <= 8000 ? tool.inputSchema : { type: 'object', description: 'Input schema omitted because it exceeded the safe context limit.' }
      : undefined
  };
}

function parseResponse(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try { return JSON.parse(trimmed) as Record<string, unknown>; } catch { /* SSE follows */ }
  const events = trimmed.split(/\r?\n\r?\n/);
  let fallback: Record<string, unknown> | undefined;
  for (const event of events.reverse()) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') continue;
    try {
      const parsed = JSON.parse(data) as Record<string, unknown>;
      if ('result' in parsed || 'error' in parsed) return parsed;
      fallback ??= parsed;
    } catch { /* inspect the next event */ }
  }
  if (fallback) return fallback;
  throw new Error('MCP server returned an unrecognized response. Expected JSON or a Streamable HTTP event stream.');
}

export class McpHttpSession {
  private sessionId?: string;
  private initialized = false;
  private connected = false;
  private modern = false;
  private negotiatedVersion = legacyProtocolVersion;
  private nextId = 1;

  constructor(private readonly server: McpServerConfig, private readonly bearerToken = '') {}

  private async post(method: string, params?: Record<string, unknown>, notification = false): Promise<Record<string, unknown> | undefined> {
    const body: Record<string, unknown> = { jsonrpc: '2.0', method };
    if (!notification) body.id = this.nextId++;
    if (params) body.params = this.modern
      ? { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': modernProtocolVersion, 'io.modelcontextprotocol/clientInfo': clientInfo, 'io.modelcontextprotocol/clientCapabilities': {} } }
      : params;
    const headers: Record<string, string> = {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...(this.bearerToken ? { authorization: `Bearer ${this.bearerToken}` } : {}),
      ...(!this.modern && this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...(this.modern ? { 'mcp-protocol-version': modernProtocolVersion, 'mcp-method': method, ...(method === 'tools/call' && typeof params?.name === 'string' ? { 'mcp-name': headerValue(params.name) } : {}) }
        : this.initialized ? { 'mcp-protocol-version': this.negotiatedVersion } : {})
    };
    let response: Response;
    try {
      response = await fetch(this.server.url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) });
    } catch (error) { throw new Error(`Could not reach MCP server ${this.server.name} at ${this.server.url}: ${String(error)}`); }
    const sessionId = response.headers.get('mcp-session-id');
    if (!this.modern && sessionId) this.sessionId = sessionId;
    const text = await response.text();
    if (!response.ok) throw new Error(`MCP server ${this.server.name} returned HTTP ${response.status}: ${text.slice(0, 800)}`);
    if (notification || response.status === 202) return undefined;
    const envelope = parseResponse(text);
    if (envelope?.error && typeof envelope.error === 'object') {
      const error = envelope.error as { code?: number; message?: string };
      throw new Error(`MCP ${method} failed (${error.code ?? 'error'}): ${error.message ?? 'unknown error'}`);
    }
    return envelope?.result as Record<string, unknown> | undefined;
  }

  async connect(): Promise<void> {
    this.modern = true;
    let discovered: Record<string, unknown> | undefined;
    try { discovered = await this.post('server/discover', {}); }
    catch (error) {
      if (isModernMcpProtocolError(error)) throw error;
      this.modern = false;
      if (!legacyServerError(error)) throw error;
    }
    if (discovered) {
      const supported = Array.isArray(discovered.supportedVersions) ? discovered.supportedVersions.filter((item): item is string => typeof item === 'string') : [];
      if (supported.includes(modernProtocolVersion)) { this.connected = true; return; }
      this.modern = false;
      if (!supported.some(version => version.startsWith('2025-'))) throw new Error(`MCP server ${this.server.name} supports no protocol version this client can use.`);
    }
    const result = await this.post('initialize', {
      protocolVersion: legacyProtocolVersion,
      capabilities: {},
      clientInfo
    });
    if (!result?.protocolVersion || typeof result.protocolVersion !== 'string') throw new Error(`MCP server ${this.server.name} returned an invalid initialize response.`);
    this.negotiatedVersion = result.protocolVersion;
    this.initialized = true;
    this.connected = true;
    await this.post('notifications/initialized', undefined, true);
  }

  async listTools(): Promise<McpToolDefinition[]> {
    if (!this.connected) await this.connect();
    const tools: McpToolDefinition[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20 && tools.length < 100; page++) {
      const result = await this.post('tools/list', cursor ? { cursor } : {}) as { tools?: unknown; nextCursor?: unknown } | undefined;
      const batch = Array.isArray(result?.tools) ? result.tools : [];
      for (const item of batch) {
        if (!item || typeof item !== 'object' || typeof (item as McpToolDefinition).name !== 'string') continue;
        tools.push(mapTool(item as McpToolDefinition));
        if (tools.length >= 100) break;
      }
      cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    if (!this.connected) await this.connect();
    const result = await this.post('tools/call', { name, arguments: args });
    const isError = result?.isError === true;
    const content = Array.isArray(result?.content)
      ? result.content.map(part => {
          if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') return (part as { text: string }).text;
          return JSON.stringify(part);
        }).join('\n')
      : result?.structuredContent ? JSON.stringify(result.structuredContent) : JSON.stringify(result ?? {});
    return { content: content.slice(0, 20000), isError };
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await fetch(this.server.url, {
        method: 'DELETE',
        headers: { 'mcp-session-id': this.sessionId, ...(this.bearerToken ? { authorization: `Bearer ${this.bearerToken}` } : {}) },
        signal: AbortSignal.timeout(5000)
      });
    } catch { /* session cleanup is best-effort */ }
    this.sessionId = undefined;
    this.initialized = false;
    this.connected = false;
  }
}

export async function createMcpSession(context: vscode.ExtensionContext, workspaceKey: string, server: McpServerConfig): Promise<McpHttpSession> {
  const tokenKey = `superintelligence.mcp.${workspaceKey}.${server.id}`;
  const token = await context.secrets.get(tokenKey) ?? '';
  return new McpHttpSession(server, token);
}

export function validateMcpUrl(value: string): string {
  const url = assertHttpServiceUrl(value, 'MCP URL');
  if (url.hash) throw new Error('Remove the URL fragment from the MCP endpoint.');
  return url.toString();
}
