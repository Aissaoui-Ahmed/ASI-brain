import * as path from 'node:path';
import * as vscode from 'vscode';
import { ignoredByRootGitignore } from './gitignore';
import { runInSandbox } from './sandbox';
import { listSkillCatalog, loadSkill, loadSkillReference } from './skills';
import { AgentPlanStep, AgentStepRecord, AgentToolCall, EditProposal } from './types';
import { compileSafeSearchRegex } from './safeRegex';
import {
  binaryExtPattern,
  containsSecretText,
  excludedGlob,
  normalizeRelativePath,
  secretPathPattern,
  validRelativePath,
  verifyWorkspaceTarget
} from './workspaceSafety';

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const builtInToolDefinitions: AgentToolDefinition[] = [
  {
    name: 'list_files',
    description: 'List workspace files (and staged changes) under an optional relative directory.',
    parameters: {
      type: 'object',
      properties: {
        directory: { type: 'string', description: 'Optional relative directory prefix (omit for workspace root).' },
        limit: { type: 'number', description: 'Maximum files to return (default 150, max 300).' }
      }
    }
  },
  {
    name: 'search_code',
    description: 'Search workspace text files (and staged edits) for a text query or regex.',
    parameters: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Substring or regex pattern to search for.' },
        path: { type: 'string', description: 'Optional relative file or directory prefix.' },
        isRegex: { type: 'boolean', description: 'Treat query as a JavaScript RegExp (default false).' }
      }
    }
  },
  {
    name: 'read_file',
    description: 'Read numbered lines of a workspace file (reflects staged edits made in this task).',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        startLine: { type: 'number', description: '1-based start line (default 1).' },
        endLine: { type: 'number', description: '1-based inclusive end line (default startLine + 249).' }
      }
    }
  },
  {
    name: 'write_file',
    description: 'Stage creating a new file or replacing an existing file with complete content.',
    parameters: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        content: { type: 'string', description: 'Complete file content.' }
      }
    }
  },
  {
    name: 'edit_file',
    description: 'Stage a targeted replacement inside an existing or staged file.',
    parameters: {
      type: 'object',
      required: ['path', 'oldText', 'newText'],
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' },
        oldText: { type: 'string', description: 'Exact text block to replace (must match uniquely).' },
        newText: { type: 'string', description: 'Replacement text.' }
      }
    }
  },
  {
    name: 'delete_file',
    description: 'Stage deleting an existing workspace file.',
    parameters: {
      type: 'object',
      required: ['path'],
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path.' }
      }
    }
  },
  {
    name: 'run_command',
    description: 'Run a build, test, or verification command in the disposable container sandbox (includes staged edits; requires approval and configured sandboxImage).',
    parameters: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: 'Shell command to execute inside /workspace in the container.' }
      }
    }
  },
  {
    name: 'update_plan',
    description: 'Update the live task checklist shown to the user with ordered steps and statuses (pending, in_progress, done, failed).',
    parameters: {
      type: 'object',
      required: ['steps'],
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'status'],
            properties: {
              title: { type: 'string', description: 'Short imperative step title (2-7 words).' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'failed'] }
            }
          }
        }
      }
    }
  },
  {
    name: 'load_skill_reference',
    description: 'Load a skill reference checklist on demand when detailed framework, security, database, or deployment rules are needed.',
    parameters: {
      type: 'object',
      required: ['skill'],
      properties: {
        skill: { type: 'string', description: 'Skill name (for example security-and-code-review, nestjs-auth, or react-vite-frontend).' },
        reference: { type: 'string', description: 'Optional checklist filename (for example review-checklist.md). Omit to list available checklists or load the sole checklist.' }
      }
    }
  },
  {
    name: 'load_skill',
    description: 'List available skills, or load one skill\'s full instructions on demand when the matched skills are not enough.',
    parameters: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'Skill name to load. Omit to list available skill names and descriptions.' }
      }
    }
  }
];

export class WorkspaceAgentSession {
  private readonly staged = new Map<string, EditProposal>();
  private plan: AgentPlanStep[] = [];
  private gitignoreRules?: string[];
  private approveAllCommands = false;
  private commandCount = 0;

  constructor(
    private readonly folder: vscode.WorkspaceFolder,
    private readonly output: vscode.OutputChannel,
    private readonly allowInternalSkills: boolean,
    private readonly extensionRoot: string = '',
    private readonly onPlanUpdate?: (steps: AgentPlanStep[]) => void
  ) {}

  getPlan(): AgentPlanStep[] {
    return this.plan;
  }

  getEdits(): EditProposal[] {
    return [...this.staged.values()];
  }

  hasEdits(): boolean {
    return this.staged.size > 0;
  }

  mergeDirectEdits(edits: EditProposal[]): void {
    for (const edit of edits) {
      const normalized = normalizeRelativePath(edit.path);
      if (!normalized || !validRelativePath(this.folder, normalized, this.allowInternalSkills)) continue;
      this.staged.set(normalized, {
        path: normalized,
        content: edit.operation === 'delete' ? '' : edit.content,
        operation: edit.operation
      });
    }
  }

  private async rules(): Promise<string[]> {
    if (this.gitignoreRules) return this.gitignoreRules;
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(this.folder.uri, '.gitignore'));
      this.gitignoreRules = Buffer.from(bytes).toString('utf8').split(/\r?\n/);
    } catch {
      this.gitignoreRules = [];
    }
    return this.gitignoreRules;
  }

  private async readDiskText(relative: string): Promise<{ text: string; exists: boolean }> {
    const uri = await verifyWorkspaceTarget(this.folder, relative, this.allowInternalSkills);
    if (!uri) throw new Error(`Invalid or unsafe workspace path: ${relative}`);
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type === vscode.FileType.Directory) throw new Error(`Path is a directory: ${relative}`);
      if (stat.size > 1_000_000) throw new Error(`File exceeds 1 MB read limit: ${relative}`);
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.includes(0)) throw new Error(`Binary file cannot be read as text: ${relative}`);
      const text = Buffer.from(bytes).toString('utf8');
      if (containsSecretText(text)) throw new Error(`Refusing to expose potential secret material in: ${relative}`);
      return { text, exists: true };
    } catch (error) {
      if ((error as vscode.FileSystemError)?.code === 'FileNotFound' || /ENOENT|FileNotFound/i.test(String(error))) {
        return { text: '', exists: false };
      }
      throw error;
    }
  }

  private async readVirtualText(relative: string): Promise<{ text: string; exists: boolean; source: 'staged' | 'disk' }> {
    const staged = this.staged.get(relative);
    if (staged) {
      if (staged.operation === 'delete') return { text: '', exists: false, source: 'staged' };
      return { text: staged.content, exists: true, source: 'staged' };
    }
    const disk = await this.readDiskText(relative);
    return { ...disk, source: 'disk' };
  }

  private async workspaceFiles(prefix = ''): Promise<string[]> {
    const rules = await this.rules();
    const cleanPrefix = normalizeRelativePath(prefix).replace(/\/+$/, '');
    const glob = cleanPrefix ? `${cleanPrefix}/**/*` : '**/*';
    const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(this.folder, glob), excludedGlob, 2000);
    const paths = new Set<string>();
    for (const uri of uris) {
      const rel = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
      if (!validRelativePath(this.folder, rel, this.allowInternalSkills) || ignoredByRootGitignore(rel, rules)) continue;
      const staged = this.staged.get(rel);
      if (staged?.operation === 'delete') continue;
      paths.add(rel);
    }
    for (const [rel, edit] of this.staged.entries()) {
      if (edit.operation === 'delete') continue;
      if (!cleanPrefix || rel === cleanPrefix || rel.startsWith(`${cleanPrefix}/`)) paths.add(rel);
    }
    return [...paths].sort();
  }

  async execute(call: AgentToolCall, onStep?: (summary: string) => void): Promise<AgentStepRecord> {
    const name = call.tool.trim();
    const args = call.arguments ?? {};
    try {
      if (name === 'list_files') {
        const dir = typeof args.directory === 'string' ? args.directory : '';
        const limit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? Math.max(1, Math.min(300, Math.floor(args.limit))) : 150;
        const files = await this.workspaceFiles(dir);
        onStep?.(`[Analyze] Listed ${files.length} workspace file(s)${dir ? ` in ${dir}` : ''}`);
        const truncated = files.length > limit;
        const shown = files.slice(0, limit);
        const text = shown.length
          ? `${shown.join('\n')}${truncated ? `\n... (${files.length - limit} more files omitted)` : ''}`
          : '(workspace is currently empty — no files found)';
        return { tool: name, arguments: args, output: text, isError: false };
      }

      if (name === 'read_file') {
        const rawPath = typeof args.path === 'string' ? args.path : '';
        const rel = normalizeRelativePath(rawPath);
        if (!rel) throw new Error('read_file requires a relative path.');
        const file = await this.readVirtualText(rel);
        if (!file.exists) throw new Error(`File does not exist: ${rel}`);
        const lines = file.text.split(/\r?\n/);
        const start = typeof args.startLine === 'number' && Number.isFinite(args.startLine) ? Math.max(1, Math.floor(args.startLine)) : 1;
        const requestedEnd = typeof args.endLine === 'number' && Number.isFinite(args.endLine) ? Math.floor(args.endLine) : start + 249;
        const end = Math.min(lines.length, Math.max(start, Math.min(start + 299, requestedEnd)));
        const numbered = lines.slice(start - 1, end).map((line, idx) => `${start + idx}: ${line}`).join('\n').slice(0, 24000);
        onStep?.(`[Analyze] Read ${rel} (lines ${start}-${end} of ${lines.length})`);
        return {
          tool: name,
          arguments: args,
          output: `File: ${rel} (${file.source}, ${lines.length} total lines)\n${numbered}`,
          isError: false
        };
      }

      if (name === 'search_code') {
        const query = typeof args.query === 'string' ? args.query : '';
        if (!query) throw new Error('search_code requires a non-empty query.');
        const prefix = typeof args.path === 'string' ? normalizeRelativePath(args.path).replace(/\/+$/, '') : '';
        const isRegex = args.isRegex === true;
        const matcher = isRegex ? compileSafeSearchRegex(query) : undefined;
        const lowerQuery = query.toLowerCase();
        const candidates = await this.workspaceFiles(prefix);
        const matches: string[] = [];
        for (const rel of candidates) {
          if (matches.length >= 50) break;
          if (binaryExtPattern.test(rel) || secretPathPattern.test(rel)) continue;
          try {
            const file = await this.readVirtualText(rel);
            if (!file.exists) continue;
            const lines = file.text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i]!;
              const hit = matcher ? matcher.test(line) : line.toLowerCase().includes(lowerQuery);
              if (hit) {
                matches.push(`${rel}:${i + 1}: ${line.trim().slice(0, 220)}`);
                if (matches.length >= 50) break;
              }
            }
          } catch { /* skip unreadable/secret/binary files */ }
        }
        onStep?.(`[Analyze] Searched "${query.slice(0, 40)}" (${matches.length} match${matches.length === 1 ? '' : 'es'})`);
        return {
          tool: name,
          arguments: args,
          output: matches.length ? matches.join('\n') : `No matches found for "${query}".`,
          isError: false
        };
      }

      if (name === 'write_file') {
        const rawPath = typeof args.path === 'string' ? args.path : '';
        const content = typeof args.content === 'string' ? args.content : undefined;
        const rel = normalizeRelativePath(rawPath);
        if (!rel || content === undefined) throw new Error('write_file requires string path and content.');
        if (Buffer.byteLength(content, 'utf8') > 1_000_000) throw new Error(`Proposed file exceeds 1 MB limit: ${rel}`);
        const uri = await verifyWorkspaceTarget(this.folder, rel, this.allowInternalSkills);
        if (!uri) throw new Error(`Path is unsafe or not allowed: ${rel}`);
        let existsOnDisk = false;
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.type === vscode.FileType.Directory) throw new Error(`Target path is an existing directory: ${rel}`);
          existsOnDisk = true;
        } catch (error) {
          if (!/ENOENT|FileNotFound/i.test(String(error))) throw error;
        }
        const operation = existsOnDisk ? 'replace' : 'create';
        this.staged.set(rel, { path: rel, content, operation });
        const lineCount = content.split(/\r?\n/).length;
        onStep?.(`[Edit] Staged ${rel} (${operation}, ${lineCount} lines)`);
        return { tool: name, arguments: { path: rel }, output: `Staged ${operation} for ${rel} (${lineCount} lines).`, isError: false };
      }

      if (name === 'edit_file') {
        const rawPath = typeof args.path === 'string' ? args.path : '';
        const oldText = typeof args.oldText === 'string' ? args.oldText : undefined;
        const newText = typeof args.newText === 'string' ? args.newText : undefined;
        const rel = normalizeRelativePath(rawPath);
        if (!rel || oldText === undefined || newText === undefined) throw new Error('edit_file requires path, oldText, and newText.');
        if (!oldText) throw new Error('edit_file oldText cannot be empty; use write_file for new files.');
        const uri = await verifyWorkspaceTarget(this.folder, rel, this.allowInternalSkills);
        if (!uri) throw new Error(`Path is unsafe or not allowed: ${rel}`);
        const file = await this.readVirtualText(rel);
        if (!file.exists) throw new Error(`Cannot edit missing file: ${rel}. Use write_file to create it.`);
        const firstIdx = file.text.indexOf(oldText);
        if (firstIdx < 0) throw new Error(`oldText was not found in ${rel}. Call read_file to inspect the exact lines before retrying.`);
        if (file.text.indexOf(oldText, firstIdx + oldText.length) >= 0) {
          throw new Error(`oldText matched multiple locations in ${rel}. Include more surrounding context lines to make it unique.`);
        }
        const updated = file.text.slice(0, firstIdx) + newText + file.text.slice(firstIdx + oldText.length);
        let existsOnDisk = false;
        try { await vscode.workspace.fs.stat(uri); existsOnDisk = true; } catch { /* created in staged */ }
        this.staged.set(rel, { path: rel, content: updated, operation: existsOnDisk ? 'replace' : 'create' });
        onStep?.(`[Edit] Staged edit to ${rel}`);
        return { tool: name, arguments: { path: rel }, output: `Staged replacement in ${rel}.`, isError: false };
      }

      if (name === 'delete_file') {
        const rawPath = typeof args.path === 'string' ? args.path : '';
        const rel = normalizeRelativePath(rawPath);
        if (!rel) throw new Error('delete_file requires a relative path.');
        const uri = await verifyWorkspaceTarget(this.folder, rel, this.allowInternalSkills);
        if (!uri) throw new Error(`Path is unsafe or not allowed: ${rel}`);
        let existsOnDisk = false;
        try { await vscode.workspace.fs.stat(uri); existsOnDisk = true; } catch { /* missing */ }
        if (!existsOnDisk) {
          if (this.staged.has(rel)) {
            this.staged.delete(rel);
            onStep?.(`[Edit] Unstaged ${rel}`);
            return { tool: name, arguments: { path: rel }, output: `Removed staged new file ${rel}.`, isError: false };
          }
          throw new Error(`Cannot delete missing file: ${rel}`);
        }
        this.staged.set(rel, { path: rel, content: '', operation: 'delete' });
        onStep?.(`[Edit] Staged deletion of ${rel}`);
        return { tool: name, arguments: { path: rel }, output: `Staged deletion for ${rel}.`, isError: false };
      }

      if (name === 'run_command') {
        const command = typeof args.command === 'string' ? args.command.trim() : '';
        if (!command) throw new Error('run_command requires a non-empty command.');
        if (this.commandCount >= 5) throw new Error('Reached the 5-command limit for this task.');
        const image = vscode.workspace.getConfiguration('superintelligence').get<string>('sandboxImage', '').trim();
        if (!image) {
          onStep?.(`[Run] Skipped sandbox command (no sandboxImage configured)`);
          return {
            tool: name,
            arguments: { command },
            output: 'No sandbox image is configured in superintelligence.sandboxImage. Do not retry run_command; continue without running shell commands.',
            isError: true
          };
        }
        if (!this.approveAllCommands) {
          const choice = await vscode.window.showWarningMessage(
            `Allow agent to run command in disposable container sandbox?\n\n${command}`,
            { modal: true },
            'Run command',
            'Allow all in this task'
          );
          if (choice === 'Allow all in this task') this.approveAllCommands = true;
          else if (choice !== 'Run command') {
            onStep?.(`[Run] Denied sandbox command: ${command}`);
            return { tool: name, arguments: { command }, output: 'The user denied running this command. Do not retry it.', isError: true };
          }
        }
        this.commandCount++;
        onStep?.(`[Run] Running in sandbox: ${command}`);
        this.output.show(true);
        const capture = { output: '' };
        const code = await runInSandbox(this.folder, command, `agent step (${path.basename(this.folder.uri.fsPath)})`, this.output, {
          stagedEdits: this.getEdits(),
          capture
        });
        const truncated = capture.output.slice(-12000);
        return {
          tool: name,
          arguments: { command },
          output: `Exit code: ${code}\n${truncated || '(no output)'}`,
          isError: code !== 0
        };
      }

      if (name === 'update_plan') {
        const rawSteps = Array.isArray(args.steps) ? args.steps : [];
        const validStatuses = new Set(['pending', 'in_progress', 'done', 'failed']);
        const parsed: AgentPlanStep[] = [];
        for (const item of rawSteps.slice(0, 10)) {
          if (!item || typeof item !== 'object') continue;
          const row = item as { title?: unknown; status?: unknown };
          const title = typeof row.title === 'string' ? row.title.trim().slice(0, 120) : '';
          const status = typeof row.status === 'string' && validStatuses.has(row.status) ? row.status as AgentPlanStep['status'] : 'pending';
          if (title) parsed.push({ title, status });
        }
        if (!parsed.length) throw new Error('update_plan requires at least one step with title and status.');
        this.plan = parsed;
        this.onPlanUpdate?.(parsed);
        const active = parsed.find(s => s.status === 'in_progress')?.title ?? parsed[parsed.length - 1]!.title;
        onStep?.(`[Plan] Checklist updated (${parsed.filter(s => s.status === 'done').length}/${parsed.length}): ${active}`);
        return { tool: name, arguments: { count: parsed.length }, output: 'Plan checklist updated.', isError: false };
      }

      if (name === 'load_skill_reference') {
        const skill = typeof args.skill === 'string' ? args.skill : '';
        const reference = typeof args.reference === 'string' ? args.reference : undefined;
        if (!skill.trim()) throw new Error('load_skill_reference requires a skill name.');
        const loaded = await loadSkillReference(this.extensionRoot, this.folder.uri.fsPath, skill, reference);
        onStep?.(`[Analyze] Loaded reference checklist: ${loaded.skill}/${loaded.reference}`);
        return {
          tool: name,
          arguments: { skill: loaded.skill, reference: loaded.reference },
          output: `Reference Checklist: ${loaded.skill}/${loaded.reference}\n\n${loaded.content}`,
          isError: false
        };
      }
      if (name === 'load_skill') {
        const skill = typeof args.skill === 'string' ? args.skill.trim() : '';
        if (!skill) {
          const catalog = await listSkillCatalog(this.extensionRoot, this.folder.uri.fsPath);
          onStep?.('[Analyze] Listed available skills');
          return {
            tool: name,
            arguments: {},
            output: catalog.length
              ? `Available skills:\n${catalog.map(item => `- ${item.name} (${item.source}): ${item.description}`).join('\n')}`
              : 'No skills are available.',
            isError: false
          };
        }
        const loaded = await loadSkill(this.extensionRoot, this.folder.uri.fsPath, skill);
        onStep?.(`[Analyze] Loaded skill: ${loaded.skill}`);
        return {
          tool: name,
          arguments: { skill: loaded.skill },
          output: `Skill: ${loaded.skill}\n${loaded.description}\n\n${loaded.content}`,
          isError: false
        };
      }

      return { tool: name, arguments: args, output: `Unknown built-in tool: ${name}`, isError: true };
    } catch (error) {
      return { tool: name, arguments: args, output: String(error), isError: true };
    }
  }
}
