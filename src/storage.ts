import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { WorkspaceData } from './types';

const emptyData = (): WorkspaceData => ({ chunks: [], memory: [], learning: [], history: [], sessions: [], mcpServers: [] });

export class WorkspaceStorage {
  private static readonly locks = new Map<string, Promise<void>>();
  private readonly dataFile: string;

  constructor(private readonly context: vscode.ExtensionContext, workspace: vscode.WorkspaceFolder) {
    const key = crypto.createHash('sha256').update(workspace.uri.toString()).digest('hex').slice(0, 24);
    this.dataFile = path.join(context.globalStorageUri.fsPath, `${key}.json`);
  }

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = WorkspaceStorage.locks.get(this.dataFile) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => current, () => current);
    WorkspaceStorage.locks.set(this.dataFile, tail);
    await previous.catch(() => undefined);
    try { return await fn(); }
    finally {
      release();
      if (WorkspaceStorage.locks.get(this.dataFile) === tail) WorkspaceStorage.locks.delete(this.dataFile);
    }
  }

  private async readUnlocked(): Promise<WorkspaceData> {
    let raw: string;
    try {
      raw = await fs.readFile(this.dataFile, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyData();
      throw error;
    }
    let parsed: WorkspaceData;
    try {
      parsed = JSON.parse(raw) as WorkspaceData;
    } catch {
      const backup = `${this.dataFile}.corrupt-${Date.now()}`;
      try { await fs.rename(this.dataFile, backup); } catch { /* best-effort backup */ }
      return emptyData();
    }
    const history = Array.isArray(parsed.history) ? parsed.history : [];
    return {
      chunks: Array.isArray(parsed.chunks) ? parsed.chunks : [],
      memory: Array.isArray(parsed.memory) ? parsed.memory : [],
      learning: Array.isArray(parsed.learning) ? parsed.learning : [],
      history,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : history.map(item => ({ id: item.id, title: item.prompt.slice(0, 80), createdAt: item.createdAt, updatedAt: item.createdAt, messages: [item] })),
      mcpServers: Array.isArray(parsed.mcpServers) ? parsed.mcpServers : [],
      indexedAt: parsed.indexedAt,
      embeddingModel: parsed.embeddingModel
    };
  }

  private async writeUnlocked(data: WorkspaceData): Promise<void> {
    await fs.mkdir(path.dirname(this.dataFile), { recursive: true });
    const temp = `${this.dataFile}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600 });
      await fs.rename(temp, this.dataFile);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async load(): Promise<WorkspaceData> {
    return this.withLock(() => this.readUnlocked());
  }

  async save(data: WorkspaceData): Promise<void> {
    return this.withLock(() => this.writeUnlocked(data));
  }

  async update(mutator: (data: WorkspaceData) => WorkspaceData | Promise<WorkspaceData>): Promise<WorkspaceData> {
    return this.withLock(async () => {
      const current = await this.readUnlocked();
      const next = await mutator(current);
      await this.writeUnlocked(next);
      return next;
    });
  }
}
