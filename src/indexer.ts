import * as vscode from 'vscode';
import { ignoredByGitignores, ignoredByRootGitignore, type GitignoreFile } from './gitignore';
import { LocalModelClient } from './modelClient';
import { secretPathPattern, secretTextPattern } from './secretPaths';
import { WorkspaceStorage } from './storage';
import { Chunk } from './types';

export { ignoredByRootGitignore };

const excluded = '**/{.git,.superintelligence,node_modules,dist,build,target,coverage,vendor,.venv,venv,__pycache__,.next,.turbo,.aws,.ssh,.azure}/**';
const secretPath = secretPathPattern;
const secretText = secretTextPattern;
const binaryExt = /\.(png|jpe?g|gif|ico|pdf|zip|gz|7z|rar|exe|dll|so|dylib|bin|lockb|woff2?|ttf|mp[34]|class|jar|wasm)$/i;

async function loadGitignoreFiles(folder: vscode.WorkspaceFolder): Promise<GitignoreFile[]> {
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/.gitignore'), excluded, 200);
  const loaded: GitignoreFile[] = [];
  for (const uri of files) {
    const relative = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    const dir = relative === '.gitignore' ? '' : relative.replace(/\/\.gitignore$/, '');
    try {
      const rules = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8').split(/\r?\n/);
      loaded.push({ dir, rules });
    } catch { /* unreadable ignore files are skipped */ }
  }
  return loaded;
}

function makeChunks(relative: string, text: string): Array<{ path: string; text: string }> {
  const lines = text.split(/\r?\n/);
  const result: Array<{ path: string; text: string }> = [];
  let current: string[] = [];
  let start = 1;
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.length > 3600) {
      if (current.length) {
        result.push({ path: `${relative}:${start}-${i}`, text: current.join('\n') });
        current = [];
        chars = 0;
      }
      for (let offset = 0; offset < line.length; offset += 3600) {
        result.push({ path: `${relative}:${i + 1}-${i + 1}`, text: line.slice(offset, offset + 3600) });
      }
      start = i + 2;
      continue;
    }
    if (chars + line.length > 3600 && current.length) {
      result.push({ path: `${relative}:${start}-${i}`, text: current.join('\n') });
      const carry = current.slice(-4);
      current = carry;
      chars = carry.reduce((n, l) => n + l.length + 1, 0);
      start = Math.max(1, i - carry.length + 1);
    }
    current.push(line);
    chars += line.length + 1;
  }
  if (current.length) result.push({ path: `${relative}:${start}-${lines.length}`, text: current.join('\n') });
  return result;
}

export async function indexWorkspace(folder: vscode.WorkspaceFolder, storage: WorkspaceStorage, model: LocalModelClient, maxBytes: number, progress?: vscode.Progress<{ message?: string; increment?: number }>): Promise<number> {
  const ignoreFiles = await loadGitignoreFiles(folder);
  const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), excluded, 20000);
  const rawChunks: Array<{ path: string; text: string }> = [];
  let visited = 0;
  for (const uri of files) {
    const relative = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
    if (secretPath.test(relative) || binaryExt.test(relative) || ignoredByGitignores(relative, ignoreFiles)) continue;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.size > maxBytes || stat.size === 0) continue;
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.includes(0)) continue;
      const text = Buffer.from(bytes).toString('utf8');
      if (secretText.test(text)) continue;
      rawChunks.push(...makeChunks(relative, text));
    } catch { /* unreadable files are skipped */ }
    visited++;
    if (visited % 100 === 0) progress?.report({ message: `Read ${visited} workspace files…` });
  }

  const chunks: Chunk[] = [];
  for (let i = 0; i < rawChunks.length; i += 32) {
    const batch = rawChunks.slice(i, i + 32);
    const vectors = await model.embeddings(batch.map(c => `${c.path}\n${c.text}`));
    for (let j = 0; j < batch.length; j++) {
      const vector = vectors[j];
      if (vector) chunks.push({ ...batch[j]!, vector });
    }
    progress?.report({ message: `Embedded ${Math.min(i + batch.length, rawChunks.length)} of ${rawChunks.length} code sections…` });
  }
  const embeddingKey = model.embeddingModelKey();
  const existing = await storage.load();
  const pendingMemories = existing.memory.filter(item => item.embeddingModel !== embeddingKey || !item.vector?.length);
  const embeddedMemories = new Map<string, number[]>();
  for (let i = 0; i < pendingMemories.length; i += 32) {
    const batch = pendingMemories.slice(i, i + 32);
    const vectors = await model.embeddings(batch.map(item => item.text));
    for (let j = 0; j < batch.length; j++) {
      const vector = vectors[j];
      if (vector) embeddedMemories.set(batch[j]!.id, vector);
    }
  }
  const pendingLearning = existing.learning.filter(item => item.embeddingModel !== embeddingKey || !item.vector?.length);
  const embeddedLearning = new Map<string, number[]>();
  for (let i = 0; i < pendingLearning.length; i += 32) {
    const batch = pendingLearning.slice(i, i + 32);
    const vectors = await model.embeddings(batch.map(item => `${item.task}\n${item.userNote}`));
    for (let j = 0; j < batch.length; j++) {
      const vector = vectors[j];
      if (vector) embeddedLearning.set(batch[j]!.id, vector);
    }
  }
  const indexedAt = new Date().toISOString();
  await storage.update(old => ({
    ...old,
    chunks,
    memory: old.memory.map(item => {
      const vector = embeddedMemories.get(item.id);
      return vector ? { ...item, vector, embeddingModel: embeddingKey } : item;
    }),
    learning: old.learning.map(item => {
      const vector = embeddedLearning.get(item.id);
      return vector ? { ...item, vector, embeddingModel: embeddingKey } : item;
    }),
    indexedAt,
    embeddingModel: embeddingKey
  }));
  return chunks.length;
}

export async function retrieve(query: string, storage: WorkspaceStorage, model: LocalModelClient, limit = 8, includeCode = true): Promise<Array<{ path: string; text: string; score: number }>> {
  const data = await storage.load();
  const embeddingKey = model.embeddingModelKey();
  const hasCode = includeCode && data.chunks.length > 0 && data.embeddingModel === embeddingKey;
  const hasMemory = data.memory.some(item => item.embeddingModel === embeddingKey && item.vector?.length);
  const hasLearning = data.learning.some(item => item.embeddingModel === embeddingKey && item.vector?.length);
  if (!hasCode && !hasMemory && !hasLearning) return [];
  const [q] = await model.embeddings([query]);
  if (!q) return [];
  const dot = (a: number[], b: number[]) => {
    let d = 0; let aa = 0; let bb = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) { d += a[i]! * b[i]!; aa += a[i]! * a[i]!; bb += b[i]! * b[i]!; }
    return aa && bb ? d / Math.sqrt(aa * bb) : 0;
  };
  const code = hasCode ? data.chunks.map(chunk => ({ path: chunk.path, text: chunk.text, score: dot(q, chunk.vector) })) : [];
  const memory = data.memory.filter(item => item.embeddingModel === embeddingKey && item.vector?.length).map(item => ({ path: `Project memory (${item.createdAt.slice(0, 10)})`, text: item.text, score: dot(q, item.vector!) }));
  const learning = data.learning.filter(item => item.embeddingModel === embeddingKey && item.vector?.length).map(item => {
    const outcome = item.rating === 'helpful' ? 'The user rated this prior response helpful.' : 'The user rated this prior response as needing work.';
    const test = item.testsPassed === undefined ? 'Tests were not recorded.' : item.testsPassed ? 'Sandboxed tests passed.' : 'Sandboxed tests failed.';
    const note = item.userNote ? ` User guidance: ${item.userNote}` : '';
    const answer = item.rating === 'helpful' ? ` Prior response pattern: ${item.assistantSummary}` : '';
    const changed = item.changedPaths.length ? ` Edited paths: ${item.changedPaths.join(', ')}.` : '';
    return { path: `Learned feedback (${item.createdAt.slice(0, 10)})`, text: `Similar previous task: ${item.task}\n${outcome} ${test}${changed}${note}${answer}`, score: dot(q, item.vector!) };
  });
  return [...code, ...memory, ...learning]
    .sort((a, b) => b.score - a.score).slice(0, limit);
}
