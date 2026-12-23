import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { ignoredByGitignores, ignoredByRootGitignore } from '../src/gitignore';
import { assertHttpServiceUrl } from '../src/httpUrl';
import { isModernMcpProtocolError, McpHttpSession, validateMcpUrl } from '../src/mcp';
import { endpointFor } from '../src/providers';
import { compileSafeSearchRegex } from '../src/safeRegex';
import { copyWorkspace, detectJsTestCommand, shouldSkipSandboxEntry } from '../src/sandboxCopy';
import { detectTests } from '../src/sandbox';
import { expandSlashCommand, requestsFileChanges } from '../src/taskIntent';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asi-brain-test-'));
  try { await run(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

describe('edit intent', () => {
  it('treats named file creates and updates as file-change requests', () => {
    assert.equal(requestsFileChanges('create index.html'), true);
    assert.equal(requestsFileChanges('add src/foo.ts'), true);
    assert.equal(requestsFileChanges('update package.json'), true);
    assert.equal(requestsFileChanges('create src/app.ts'), true);
  });

  it('still ignores read-only questions and negated edits', () => {
    assert.equal(requestsFileChanges('what files should I change?'), false);
    assert.equal(requestsFileChanges('do not edit any files'), false);
    assert.equal(requestsFileChanges('review the code'), false);
  });

  it('expands slash commands into explicit task instructions', () => {
    assert.match(expandSlashCommand('/plan add auth'), /step-by-step plan/i);
    assert.match(expandSlashCommand('/fix login'), /Diagnose and fix/i);
    assert.equal(expandSlashCommand('create index.html'), 'create index.html');
  });
});

describe('sandbox copy and test detection', () => {
  it('skips secret files and keeps ordinary source files', () => {
    assert.equal(shouldSkipSandboxEntry('id_rsa', 'id_rsa'), true);
    assert.equal(shouldSkipSandboxEntry('certs/server.pem', 'server.pem'), true);
    assert.equal(shouldSkipSandboxEntry('keys/app.key', 'app.key'), true);
    assert.equal(shouldSkipSandboxEntry('.env', '.env'), true);
    assert.equal(shouldSkipSandboxEntry('src/index.ts', 'index.ts'), false);
    assert.equal(shouldSkipSandboxEntry('node_modules/left-pad/index.js', 'index.js'), false);
  });

  it('copies node_modules and omits private keys', async () => {
    await withTempDir(async dir => {
      const source = path.join(dir, 'src-ws');
      const target = path.join(dir, 'copy');
      await fs.mkdir(path.join(source, 'src'), { recursive: true });
      await fs.mkdir(path.join(source, 'node_modules', 'demo'), { recursive: true });
      await fs.writeFile(path.join(source, 'src', 'index.ts'), 'export const n = 1;\n');
      await fs.writeFile(path.join(source, 'node_modules', 'demo', 'index.js'), 'module.exports = 1;\n');
      await fs.writeFile(path.join(source, 'id_rsa'), 'not-a-real-key\n');
      await fs.writeFile(path.join(source, 'server.pem'), 'not-a-real-cert\n');
      await copyWorkspace(source, target);
      await fs.access(path.join(target, 'src', 'index.ts'));
      await fs.access(path.join(target, 'node_modules', 'demo', 'index.js'));
      await assert.rejects(fs.access(path.join(target, 'id_rsa')));
      await assert.rejects(fs.access(path.join(target, 'server.pem')));
    });
  });

  it('chooses the package manager from lockfiles', async () => {
    await withTempDir(async dir => {
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
      assert.equal(await detectJsTestCommand(dir), 'npm test');
      await fs.writeFile(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
      assert.equal(await detectJsTestCommand(dir), 'pnpm test');
      const detected = await detectTests(dir);
      assert.equal(detected[0]?.command, 'pnpm test');
    });
  });
});

describe('URL and regex guards', () => {
  it('allows loopback HTTP and rejects remote HTTP', () => {
    assert.equal(assertHttpServiceUrl('http://127.0.0.1:8080/v1', 'endpoint').hostname, '127.0.0.1');
    assert.throws(() => assertHttpServiceUrl('http://example.com/mcp', 'MCP URL'), /localhost/);
    assert.equal(validateMcpUrl('https://mcp.example/mcp'), 'https://mcp.example/mcp');
    assert.throws(() => validateMcpUrl('http://mcp.example/mcp'), /localhost/);
  });

  it('normalizes local model endpoints and rejects unsafe URLs', () => {
    assert.equal(endpointFor('llamaCpp', 'http://127.0.0.1:8080/v1/chat/completions'), 'http://127.0.0.1:8080/v1');
    assert.throws(() => endpointFor('customOpenAI', 'http://models.example/v1'), /localhost/);
    assert.equal(endpointFor('customOpenAI', 'https://models.example/v1'), 'https://models.example/v1');
  });

  it('rejects catastrophic search regular expressions', () => {
    assert.equal(compileSafeSearchRegex('foo.+bar').test('FOOzzbar'), true);
    assert.throws(() => compileSafeSearchRegex('(a+)+$'), /catastrophic/);
  });
});

describe('gitignore matching', () => {
  it('honors character classes and nested ignore files', () => {
    assert.equal(ignoredByRootGitignore('debug.log', ['*.log']), true);
    assert.equal(ignoredByRootGitignore('file1.txt', ['file[0-9].txt']), true);
    assert.equal(ignoredByGitignores('pkg/secret.txt', [
      { dir: '', rules: [] },
      { dir: 'pkg', rules: ['secret.txt'] }
    ]), true);
    assert.equal(ignoredByGitignores('secret.txt', [
      { dir: 'pkg', rules: ['secret.txt'] }
    ]), false);
  });
});

describe('MCP protocol handling', () => {
  it('treats unsupported protocol version errors as modern, not legacy', () => {
    assert.equal(isModernMcpProtocolError('MCP server demo returned HTTP 400: {"error":{"code":-32022,"message":"Unsupported protocol version"}}'), true);
    assert.equal(isModernMcpProtocolError('MCP server demo returned HTTP 404: missing'), false);
  });

  it('follows tools/list pagination', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; params?: Record<string, unknown> };
      calls.push(body);
      if (body.method === 'server/discover') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { supportedVersions: ['2026-07-28'] } }), { status: 200 });
      }
      if (body.method === 'tools/list' && !body.params?.cursor) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'alpha' }], nextCursor: 'page-2' } }), { status: 200 });
      }
      if (body.method === 'tools/list' && body.params?.cursor === 'page-2') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { tools: [{ name: 'beta' }] } }), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;
    try {
      const session = new McpHttpSession({ id: 'demo', name: 'demo', url: 'https://mcp.example/mcp', enabled: true });
      const tools = await session.listTools();
      assert.deepEqual(tools.map(tool => tool.name), ['alpha', 'beta']);
      assert.equal(calls.filter(call => call.method === 'tools/list').length, 2);
    } finally {
      globalThis.fetch = original;
    }
  });
});
