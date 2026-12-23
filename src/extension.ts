import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { builtInToolDefinitions, WorkspaceAgentSession } from './agentTools';
import { ignoredByRootGitignore, indexWorkspace, retrieve } from './indexer';
import { LocalModelClient } from './modelClient';
import { getProvider } from './providers';
import { discoverProfile, formatProfile } from './profile';
import { runInSandbox, detectTests } from './sandbox';
import { WorkspaceStorage } from './storage';
import { SuperintelligencePanel } from './panel';
import { expandSlashCommand, requestsFileChanges } from './taskIntent';
import { formatSkillsForPrompt, loadAlwaysOnSkills, matchSkills } from './skills';
import { loadWorkspaceRules } from './workspaceRules';
import { AgentPlanStep, AgentStepRecord, ChatSession, EditProposal, LearningExample, McpServerConfig, McpToolResult, MemoryItem, TaskHistoryItem } from './types';
import { createMcpSession, McpHttpSession, validateMcpUrl } from './mcp';
import { containsSecretText, excludedGlob, validRelativePath, verifyWorkspaceTarget } from './workspaceSafety';

let output: vscode.OutputChannel;
const profileCache = new Map<string, ReturnType<typeof discoverProfile>>();
const profileWatchers = new Set<string>();
const dirtyIndexes = new Set<string>();
const previewContents = new Map<string, string>();
const previewEmitter = new vscode.EventEmitter<vscode.Uri>();
const previewScheme = 'superintelligence-preview';

function workspaceProfile(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder): ReturnType<typeof discoverProfile> {
  const key = folder.uri.toString();
  let cached = profileCache.get(key);
  if (!cached) {
    cached = discoverProfile(folder);
    profileCache.set(key, cached);
    void cached.catch(() => profileCache.delete(key));
  }
  if (!profileWatchers.has(key)) {
    const pattern = new vscode.RelativePattern(folder, '**/{package.json,tsconfig.json,pyproject.toml,requirements.txt,Pipfile,Cargo.toml,go.mod,pom.xml,build.gradle,build.gradle.kts,*.csproj,*.sln,composer.json,Gemfile,pubspec.yaml,Package.swift,Makefile,CMakeLists.txt}');
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    const invalidate = () => profileCache.delete(key);
    watcher.onDidCreate(invalidate);
    watcher.onDidChange(invalidate);
    watcher.onDidDelete(invalidate);
    profileWatchers.add(key);
    context.subscriptions.push(watcher);
  }
  return cached;
}

function taskNeedsStableEnvironment(prompt: string): boolean {
  return /\b(os|operating system|editor|vscode|antigravity|windows|macos|mac os|linux|platform|architecture)\b/i.test(prompt);
}

function mentionedFilePaths(prompt: string): string[] {
  return [...prompt.matchAll(/@"([^"]+)"|@([^\s@]+)/g)].map(match => (match[1] ?? match[2]!).replace(/\\/g, '/'));
}

function matchesMentionedPath(candidate: string, mentions: string[]): boolean {
  const normalized = candidate.replace(/\\/g, '/');
  if (mentions.includes(normalized)) return true;
  const levenshtein = (a: string, b: string): number => {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let diagonal = row[0]!;
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const previous = row[j]!;
        row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
        diagonal = previous;
      }
    }
    return row[b.length]!;
  };
  return mentions.some(mention => {
    const target = mention.replace(/\\/g, '/');
    const candidateSlash = normalized.lastIndexOf('/');
    const targetSlash = target.lastIndexOf('/');
    const candidateExt = path.extname(normalized);
    return normalized.slice(0, candidateSlash) === target.slice(0, targetSlash)
      && candidateExt === path.extname(target)
      && levenshtein(path.basename(normalized, candidateExt), path.basename(target, candidateExt)) <= 2;
  });
}

function explicitlyEditsMentionedFile(prompt: string): boolean {
  return mentionedFilePaths(prompt).length > 0 && requestsFileChanges(prompt);
}

function activeFolder(): vscode.WorkspaceFolder | undefined {
  const editor = vscode.window.activeTextEditor;
  const editorFolder = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
  return editorFolder ?? vscode.workspace.workspaceFolders?.[0];
}

async function ensureWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const current = activeFolder();
  if (current) return current;
  const [uri] = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: 'Open workspace folder' }) ?? [];
  if (!uri) return undefined;
  const folders = vscode.workspace.workspaceFolders ?? [];
  const name = path.basename(uri.fsPath);
  if (!vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri, name })) return undefined;
  return vscode.workspace.getWorkspaceFolder(uri) ?? { uri, name, index: folders.length };
}

function getStorage(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder): WorkspaceStorage {
  return new WorkspaceStorage(context, folder);
}

function mcpWorkspaceKey(folder: vscode.WorkspaceFolder): string {
  return crypto.createHash('sha256').update(folder.uri.toString()).digest('hex').slice(0, 24);
}

function mcpSecretKey(folder: vscode.WorkspaceFolder, serverId: string): string {
  return `superintelligence.mcp.${mcpWorkspaceKey(folder)}.${serverId}`;
}

async function showMarkdown(title: string, content: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
  await vscode.window.showTextDocument(doc, { preview: false });
  output.appendLine(`${title}\n${content}\n`);
}

async function closePreviewTabs(previewUris: Set<string>): Promise<void> {
  if (!previewUris.size) return;
  const toClose: vscode.Tab[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (input instanceof vscode.TabInputTextDiff) {
        if (previewUris.has(input.modified.toString()) || previewUris.has(input.original.toString())) {
          toClose.push(tab);
        }
      } else if (input instanceof vscode.TabInputText && previewUris.has(input.uri.toString())) {
        toClose.push(tab);
      }
    }
  }
  if (toClose.length) {
    try { await vscode.window.tabGroups.close(toClose, true); } catch { /* best-effort tab cleanup */ }
  }
}

async function applyOrReviewEdits(folder: vscode.WorkspaceFolder, edits: EditProposal[], allowInternalSkills = false): Promise<boolean> {
  const deduplicated = new Map<string, EditProposal>();
  for (const edit of edits) {
    const target = validRelativePath(folder, edit.path, allowInternalSkills);
    if (!target) { output.appendLine(`[Safety] Skipped unsafe proposed path: ${edit.path}`); continue; }
    deduplicated.set(target.toString(), edit);
  }
  const safe: Array<{ edit: EditProposal; target: vscode.Uri; left?: vscode.Uri; right?: vscode.Uri; original?: string }> = [];
  const previewUris = new Set<string>();
  const registerPreview = (labelPath: string, side: 'left' | 'right', content: string): vscode.Uri => {
    const uri = vscode.Uri.from({
      scheme: previewScheme,
      path: `/${labelPath.replace(/^\/+/, '')}`,
      query: `${side}-${crypto.randomUUID()}`
    });
    previewContents.set(uri.toString(), content);
    previewUris.add(uri.toString());
    previewEmitter.fire(uri);
    return uri;
  };
  try {
    for (const edit of deduplicated.values()) {
      if (Buffer.byteLength(edit.content, 'utf8') > 1_000_000) { output.appendLine(`[Safety] Skipped oversized proposed file: ${edit.path}`); continue; }
      const target = await verifyWorkspaceTarget(folder, edit.path, allowInternalSkills);
      if (!target) { output.appendLine(`[Safety] Skipped unsafe or symlink-escaped target path: ${edit.path}`); continue; }
      let original: string | undefined;
      try { await vscode.workspace.fs.stat(target); original = (await vscode.workspace.openTextDocument(target)).getText(); } catch { /* proposed new file */ }
      if (edit.operation === 'delete' && original === undefined) { output.appendLine(`[Safety] Skipped deletion for missing file: ${edit.path}`); continue; }
      const left = original !== undefined ? target : registerPreview(edit.path, 'left', '');
      const right = registerPreview(edit.path, 'right', edit.content);
      safe.push({ edit, target, left, right, original });
    }
    if (!safe.length) return false;
    for (const item of safe) {
      await vscode.commands.executeCommand('vscode.diff', item.left!, item.right!, `Proposed: ${item.edit.path}`, { preview: false });
    }
    const choice = await vscode.window.showWarningMessage(`Review ${safe.length} proposed file change${safe.length === 1 ? '' : 's'} in the open diffs. Apply them to the workspace?`, { modal: true }, 'Apply edits');
    await closePreviewTabs(previewUris);
    if (choice !== 'Apply edits') return false;
    for (const item of safe) {
      let exists = false;
      try { await vscode.workspace.fs.stat(item.target); exists = true; } catch { /* new file */ }
      if (item.original === undefined) {
        if (exists) { vscode.window.showWarningMessage(`A file was created while reviewing the proposal. No edits were applied: ${item.edit.path}`); return false; }
        continue;
      }
      if (!exists) { vscode.window.showWarningMessage(`Workspace file was removed while reviewing the proposal. No edits were applied: ${item.edit.path}`); return false; }
      try {
        const current = (await vscode.workspace.openTextDocument(item.target)).getText();
        if (current !== item.original) {
          vscode.window.showWarningMessage(`Workspace file changed while reviewing the proposal. No edits were applied: ${item.edit.path}`);
          return false;
        }
      } catch {
        vscode.window.showWarningMessage(`Workspace file changed while reviewing the proposal. No edits were applied: ${item.edit.path}`);
        return false;
      }
    }
    const workspaceEdit = new vscode.WorkspaceEdit();
    for (const item of safe) {
      if (item.edit.operation === 'delete') {
        workspaceEdit.deleteFile(item.target, { recursive: false, ignoreIfNotExists: false });
        continue;
      }
      await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(item.target, '..'));
      if (item.original === undefined) {
        workspaceEdit.createFile(item.target, { overwrite: false, ignoreIfExists: false });
        workspaceEdit.insert(item.target, new vscode.Position(0, 0), item.edit.content);
      } else {
        const document = await vscode.workspace.openTextDocument(item.target);
        workspaceEdit.replace(item.target, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), item.edit.content);
      }
    }
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) vscode.window.showErrorMessage('VS Code could not apply the complete edit set. No further changes were made.');
    else {
      for (const item of safe) {
        if (item.edit.operation === 'delete') continue;
        try {
          const document = await vscode.workspace.openTextDocument(item.target);
          if (document.isDirty) await document.save();
        } catch { /* best-effort save to disk before sandbox verification */ }
      }
      dirtyIndexes.add(folder.uri.toString());
    }
    return applied;
  } finally {
    for (const key of previewUris) previewContents.delete(key);
  }
}

async function index(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder, model: LocalModelClient, force = false): Promise<number> {
  const storage = getStorage(context, folder);
  const key = folder.uri.toString();
  const existing = await storage.load();
  const indexedAt = existing.indexedAt ? Date.parse(existing.indexedAt) : 0;
  if (!force && !dirtyIndexes.has(key) && existing.embeddingModel === model.embeddingModelKey() && indexedAt > 0 && Date.now() - indexedAt < 10 * 60 * 1000) {
    output.appendLine('[Index] Reusing the recent workspace index.');
    return existing.chunks.length;
  }
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Superintelligence: indexing workspace', cancellable: false }, progress =>
    indexWorkspace(folder, storage, model, vscode.workspace.getConfiguration('superintelligence').get<number>('maxIndexedFileBytes', 300000), progress).then(count => { dirtyIndexes.delete(key); return count; }));
}

interface RunTaskOptions {
  promptValue?: string;
  conversationHistory?: Array<{ prompt: string; response: string }>;
  signal?: AbortSignal;
  onStep?: (text: string) => void;
  onPlan?: (steps: AgentPlanStep[]) => void;
  onEdits?: (edits: Array<{ path: string; operation: string; lines: number; applied: boolean }>) => void;
  onResponse?: (text: string) => void;
}

async function runTask(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder, model: LocalModelClient, options: RunTaskOptions = {}): Promise<void> {
  const { promptValue, conversationHistory = [], signal, onStep, onPlan, onEdits, onResponse } = options;
  const rawPrompt = promptValue ?? await vscode.window.showInputBox({ title: 'Superintelligence coding task', prompt: 'Describe the bug, feature, refactor, or code question.', ignoreFocusOut: true });
  if (!rawPrompt?.trim()) return;
  const prompt = expandSlashCommand(rawPrompt);
  output.appendLine(`[Task] Started in workspace: ${folder.name}`);
  const cfg = vscode.workspace.getConfiguration('superintelligence');
  getProvider(cfg.get<string>('modelProvider', ''));
  const editor = vscode.window.activeTextEditor;
  const selected = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.toString() === folder.uri.toString()
    ? editor.document.getText(editor.selection).slice(0, 12000) : '';
  const localMentionedEdit = explicitlyEditsMentionedFile(prompt);
  const allowSkillsDir = /\.superintelligence\b/i.test(prompt);
  const maxAgentSteps = Math.max(1, Math.min(30, cfg.get<number>('maxAgentSteps', 12)));
  const sandboxConfigured = !!cfg.get<string>('sandboxImage', '').trim();
  const mcpSessions = new Map<string, { server: McpServerConfig; session: McpHttpSession }>();
  const agentSession = new WorkspaceAgentSession(folder, output, allowSkillsDir, context.extensionUri.fsPath, steps => onPlan?.(steps));
  try {
    const profile = formatProfile(await workspaceProfile(context, folder), taskNeedsStableEnvironment(prompt));
    let skillInstructions = '';
    try {
      const alwaysOnSkills = await loadAlwaysOnSkills(context.extensionUri.fsPath, folder.uri.fsPath);
      const matchedSkills = await matchSkills(context.extensionUri.fsPath, folder.uri.fsPath, prompt, profile);
      skillInstructions = formatSkillsForPrompt([...alwaysOnSkills, ...matchedSkills]);
      output.appendLine(alwaysOnSkills.length
        ? `[Skills] Always-on: ${alwaysOnSkills.map(skill => skill.name).join(', ')}.`
        : '[Skills] Cognitive architecture skill was not loaded.');
      output.appendLine(matchedSkills.length
        ? `[Skills] Matched ${matchedSkills.map(skill => `${skill.name} (${skill.source}${skill.references.length ? `, ${skill.references.length} ref` : ''})`).join(', ')}.`
        : '[Skills] No task-specific skills matched this prompt.');
    } catch (error) { output.appendLine(`[Skills] Skill loading was skipped: ${String(error)}`); }
    let workspaceRules = '';
    try {
      workspaceRules = await loadWorkspaceRules(folder.uri.fsPath);
      output.appendLine(workspaceRules ? '[Rules] Loaded workspace AGENTS.md / GEMINI.md guidance.' : '[Rules] No workspace rule files found.');
    } catch (error) { output.appendLine(`[Rules] Workspace rule loading was skipped: ${String(error)}`); }
    if (!localMentionedEdit) {
      try {
        await index(context, folder, model);
      } catch (indexError) {
        output.appendLine(`[Index] Proceeding with agent workspace tools (embedding index skipped: ${String(indexError)})`);
      }
    } else {
      output.appendLine('[Index] Skipping full indexing for the direct @file change; current target file content will be read directly.');
    }
    let contextItems: Array<{ path: string; text: string; score: number }> = [];
    try {
      contextItems = await retrieve(prompt, getStorage(context, folder), model, localMentionedEdit ? 4 : 8, !localMentionedEdit);
    } catch {
      /* agent tools can inspect files directly even without an embedding server */
    }
    const requestedPaths = [...prompt.matchAll(/@"([^"]+)"|@([^\s@]+)/g)].map(match => match[1] ?? match[2]!).slice(0, 3);
    if (requestedPaths.length) {
      const gitignoreUri = vscode.Uri.joinPath(folder.uri, '.gitignore');
      let rules: string[] = [];
      try { rules = Buffer.from(await vscode.workspace.fs.readFile(gitignoreUri)).toString('utf8').split(/\r?\n/); } catch { /* optional */ }
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/*'), excludedGlob, 20000);
      const available = new Map(files.map(uri => [vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'), uri]));
      for (const mention of requestedPaths) {
        const typedPath = mention.replace(/\\/g, '/');
        const matches = available.has(typedPath) ? [typedPath] : [...available.keys()].filter(candidate => matchesMentionedPath(candidate, [typedPath]));
        const relative = matches.length === 1 ? matches[0]! : typedPath;
        const uri = available.get(relative);
        if (!uri || !validRelativePath(folder, relative, allowSkillsDir) || ignoredByRootGitignore(relative, rules)) continue;
        try {
          const stat = await vscode.workspace.fs.stat(uri);
          if (stat.size > 60000) continue;
          const bytes = await vscode.workspace.fs.readFile(uri);
          if (bytes.includes(0)) continue;
          const text = Buffer.from(bytes).toString('utf8');
          if (containsSecretText(text)) continue;
          contextItems.unshift({ path: relative, text: text.slice(0, 30000), score: 1 });
        } catch { /* missing or unreadable mention */ }
      }
    }
    output.appendLine(`[Task] Retrieved ${contextItems.length} initial context sections.`);
    const workspaceData = await getStorage(context, folder).load();
    const activeServers = localMentionedEdit ? [] : workspaceData.mcpServers.filter(server => server.enabled).slice(0, 20);
    if (localMentionedEdit) output.appendLine('[MCP] Skipping tool discovery for a direct @file edit; the local file is provided as task context.');
    const availableTools: Array<{ serverId: string; serverName: string; tool: import('./types').McpToolDefinition }> = [];
    for (const server of activeServers) {
      try {
        const session = await createMcpSession(context, mcpWorkspaceKey(folder), server);
        const tools = await session.listTools();
        mcpSessions.set(server.id, { server, session });
        for (const tool of tools) {
          if (availableTools.length >= 50) break;
          availableTools.push({ serverId: server.id, serverName: server.name, tool });
        }
        output.appendLine(`[MCP] ${server.name}: discovered ${tools.length} tool(s).`);
      } catch (error) { output.appendLine(`[MCP] Could not connect to ${server.name}: ${String(error)}`); }
    }
    const mcpResults: McpToolResult[] = [];
    const agentSteps: AgentStepRecord[] = [];
    const deniedMcpCalls = new Set<string>();
    const requestedFileChanges = requestsFileChanges(prompt);
    let executedMcpCalls = 0;

    const makeProgressReporter = () => {
      let announced = false;
      return () => {
        if (!announced) {
          announced = true;
          onStep?.('[Analyze] Generating response…');
        }
      };
    };

    const noteReasoning = (reasoning?: string) => {
      if (!reasoning?.trim()) return;
      onStep?.(`[Think] ${reasoning}`);
      output.appendLine(`[Think] ${reasoning}`);
    };
    onStep?.('[Analyze] Thinking & inspecting workspace…');
    let result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Superintelligence agent running', cancellable: false }, () =>
      model.task({
        prompt,
        profile,
        context: contextItems,
        selectedText: selected,
        conversationHistory,
        agentTools: builtInToolDefinitions,
        agentSteps,
        mcpTools: availableTools,
        mcpResults,
        skillInstructions,
        workspaceRules,
        sandboxConfigured,
        signal,
        onProgress: makeProgressReporter()
      })
    );
    noteReasoning(result.reasoning);

    let completed = false;
    for (let step = 0; step < maxAgentSteps; step++) {
      if (signal?.aborted) throw new Error('Task cancelled by user.');
      if (!result.toolCalls.length && !result.mcpCalls.length) {
        completed = true;
        break;
      }
      if (step === maxAgentSteps - 1) {
        output.appendLine(`[Agent] Step budget (${maxAgentSteps}) reached; requesting final response.`);
        onStep?.('[Plan] Finalizing response…');
        result = await model.task({
          prompt,
          profile,
          context: contextItems,
          selectedText: selected,
          conversationHistory,
          agentTools: [],
          agentSteps,
          mcpTools: [],
          mcpResults,
          finalResponseOnly: true,
          skillInstructions,
          workspaceRules,
          sandboxConfigured,
          signal
        });
        noteReasoning(result.reasoning);
        result.mcpCalls = [];
        result.toolCalls = [];
        completed = true;
        break;
      }
      for (const call of result.toolCalls.slice(0, 5)) {
        if (signal?.aborted) throw new Error('Task cancelled by user.');
        const record = await agentSession.execute(call, summary => {
          onStep?.(summary);
          output.appendLine(`[Agent] ${summary}`);
        });
        agentSteps.push(record);
      }
      for (const call of result.mcpCalls) {
        if (signal?.aborted) throw new Error('Task cancelled by user.');
        const configured = mcpSessions.get(call.serverId);
        const tool = availableTools.find(item => item.serverId === call.serverId && item.tool.name === call.toolName);
        const callKey = `${call.serverId}\0${call.toolName}`;
        if (!configured || !tool) {
          mcpResults.push({ serverId: call.serverId, serverName: configured?.server.name ?? call.serverId, toolName: call.toolName, content: 'Call rejected: this server/tool is not in the configured enabled tool list.', isError: true });
          continue;
        }
        if (deniedMcpCalls.has(callKey)) {
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: 'Call rejected: the user already denied this tool during this task.', isError: true });
          continue;
        }
        if (executedMcpCalls >= 5) {
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: 'Call not run: this task reached the five-call MCP limit.', isError: true });
          continue;
        }
        const argsText = JSON.stringify(call.arguments, null, 2);
        if (Buffer.byteLength(argsText, 'utf8') > 5000) {
          deniedMcpCalls.add(callKey);
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: 'Call denied: arguments exceeded the 5 KB review limit.', isError: true });
          continue;
        }
        const approved = await vscode.window.showWarningMessage(
          `Allow MCP tool call?\n\nServer: ${configured.server.name}\nEndpoint: ${configured.server.url}\nTool: ${call.toolName}\nArguments:\n${argsText}`,
          { modal: true }, 'Approve tool call', 'Deny'
        );
        if (approved !== 'Approve tool call') {
          deniedMcpCalls.add(callKey);
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: 'The user denied this tool call. Do not retry it.', isError: true });
          output.appendLine(`[MCP] User denied ${configured.server.name}/${call.toolName}.`);
          continue;
        }
        executedMcpCalls++;
        onStep?.(`[MCP] Calling ${configured.server.name}/${call.toolName}`);
        output.appendLine(`[MCP] Calling ${configured.server.name}/${call.toolName} after user approval.`);
        try {
          const value = await configured.session.callTool(call.toolName, call.arguments);
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: value.content, isError: value.isError });
        } catch (error) {
          mcpResults.push({ serverId: call.serverId, serverName: configured.server.name, toolName: call.toolName, content: String(error), isError: true });
        }
      }
      onStep?.(`[Plan] Step ${step + 2}: Planning next action…`);
      result = await model.task({
        prompt,
        profile,
        context: contextItems,
        selectedText: selected,
        conversationHistory,
        agentTools: builtInToolDefinitions,
        agentSteps,
        mcpTools: availableTools,
        mcpResults,
        skillInstructions,
        workspaceRules,
        sandboxConfigured,
        signal,
        onProgress: makeProgressReporter()
      });
      noteReasoning(result.reasoning);
    }
    if (!completed && (result.mcpCalls.length || result.toolCalls.length)) {
      output.appendLine('[Agent] Task ended with pending tool requests; no unapproved actions will be executed.');
    }
    const filterDisallowedEdits = (edits: EditProposal[]) => allowSkillsDir
      ? edits
      : edits.filter(edit => {
          const normalized = edit.path.replace(/\\/g, '/').trim().replace(/^\.\//, '');
          const isInternalSkill = normalized === '.superintelligence' || normalized.startsWith('.superintelligence/');
          if (isInternalSkill) output.appendLine(`[Safety] Skipped unrequested .superintelligence edit: ${edit.path}`);
          return !isInternalSkill;
        });
    agentSession.mergeDirectEdits(filterDisallowedEdits(result.edits));
    let finalEdits = agentSession.getEdits();
    const wantsNewItem = /^\s*(?:create|add|make|generate|new|scaffold|build)\b/i.test(prompt) && !/@(?:"[^"]+"|[^\s@]+)/.test(prompt);
    const missingNewFile = wantsNewItem && finalEdits.length > 0 && !finalEdits.some(e => e.operation === 'create');
    if (requestedFileChanges && (finalEdits.length === 0 || missingNewFile)) {
      output.appendLine(missingNewFile
        ? '[Task] Prompt asked to add/create a new item, but no new file was created; retrying in edit-only mode.'
        : '[Task] No file edits were staged or returned for a file-change request; retrying once in edit-only mode.');
      onStep?.('[Edit] Preparing file edits…');
      result = await model.task({
        prompt,
        profile,
        context: contextItems,
        selectedText: selected,
        conversationHistory,
        agentTools: [],
        agentSteps,
        mcpTools: [],
        mcpResults,
        finalResponseOnly: true,
        forceFileEdit: true,
        skillInstructions,
        workspaceRules,
        sandboxConfigured,
        signal
      });
      noteReasoning(result.reasoning);
      result.mcpCalls = [];
      for (const call of result.toolCalls) {
        if (call.tool === 'write_file' || call.tool === 'edit_file' || call.tool === 'delete_file') {
          const record = await agentSession.execute(call, summary => {
            onStep?.(summary);
            output.appendLine(`[Agent] ${summary}`);
          });
          agentSteps.push(record);
        }
      }
      result.toolCalls = [];
      agentSession.mergeDirectEdits(filterDisallowedEdits(result.edits));
      finalEdits = agentSession.getEdits();
      if (finalEdits.length === 0) {
        result.response = `I could not produce reviewable file changes for this request, so no files were changed. The model must use write_file/edit_file or return complete file contents in edits. Try again after checking that the selected model supports reliable JSON responses.\n\n${result.response}`;
      }
    }
    if (finalEdits.length && !result.response.trim()) {
      result.response = 'I prepared the requested file changes. Review the proposed diffs and choose Apply edits to save them.';
    }
    output.appendLine(`[Task] Finished in ${agentSteps.length} tool call(s); ${finalEdits.length} file edit(s); ${executedMcpCalls} approved MCP call(s).`);
    const fileSummary = finalEdits.length ? `\n\n**Files proposed**\n${finalEdits.map(edit => `- \`${edit.path}\` (${edit.operation ?? 'update'})`).join('\n')}` : '';
    const citations = contextItems.length ? `\n\n**Workspace sources used**\n${contextItems.map(item => `- \`${item.path}\``).join('\n')}` : '';
    const usedTools = [...new Set(mcpResults.filter(item => !item.isError).map(item => `${item.serverName}: ${item.toolName}`))];
    const mcpSources = usedTools.length ? `\n\n**Approved MCP tools used**\n${usedTools.map(item => `- ${item}`).join('\n')}` : '';
    const groundedResponse = `${result.response}${fileSummary}${citations}${mcpSources}`;
    if (onResponse) onResponse(groundedResponse);
    else await showMarkdown('Superintelligence response', groundedResponse);
    let editsApplied = false;
    let testsPassed: boolean | undefined;
    if (finalEdits.length) {
      onStep?.(`[Review] Waiting for diff approval (${finalEdits.length} file(s))…`);
      editsApplied = await applyOrReviewEdits(folder, finalEdits, allowSkillsDir);
      onEdits?.(finalEdits.map(edit => ({
        path: edit.path,
        operation: edit.operation ?? 'update',
        lines: edit.operation === 'delete' ? 0 : edit.content.split(/\r?\n/).length,
        applied: editsApplied
      })));
      if (!editsApplied) vscode.window.showInformationMessage('Proposed edits were not applied.');
      else {
        onStep?.(`[Edit] Saved ${finalEdits.length} file(s) to workspace`);
        const tests = await detectTests(folder.uri.fsPath);
        if (!tests.length) {
          vscode.window.showInformationMessage('Edits applied. No supported test command was detected.');
        } else if (!sandboxConfigured) {
          testsPassed = undefined;
          vscode.window.showWarningMessage('Edits applied, but sandboxed tests did not run because superintelligence.sandboxImage is not set.');
        } else {
          output.show(true);
          testsPassed = true;
          for (const test of tests) {
            try {
              onStep?.(`[Run] Running sandboxed test: ${test.command}`);
              const code = await runInSandbox(folder, test.command, test.label, output);
              if (code !== 0) {
                testsPassed = false;
                vscode.window.showWarningMessage(`Sandboxed test command failed (exit ${code}): ${test.command}. See Superintelligence output.`);
              }
            } catch (error) {
              testsPassed = undefined;
              output.appendLine(`[Sandbox error] ${String(error)}`);
              vscode.window.showErrorMessage(`Sandboxed test did not run: ${String(error)}`);
              break;
            }
          }
        }
      }
    }
    void captureLearning(context, folder, model, prompt, result.response, finalEdits.map(edit => edit.path), editsApplied, testsPassed)
      .catch(error => output.appendLine(`[Learning error] ${String(error)}`));
  } catch (error) {
    const details = String(error);
    const embeddingsUnavailable = details.includes('does not support embeddings') || details.includes('supports embeddings');
    const providerMissing = details.includes('No local model provider is selected');
    const endpointMissing = details.includes('Set the API base URL');
    const timedOut = details.includes('timed out');
    const serverUnreachable = details.includes('Could not reach');
    const needsModelSetup = providerMissing || endpointMissing || serverUnreachable || embeddingsUnavailable;
    if (onResponse && timedOut) {
      onResponse(`Request timed out: ${details}\n\nThe server is reachable, but generation stalled or exceeded the timeout. Check the model server logs, ensure the loaded model has enough context size (\`--ctx-size\`), or try a more specific prompt.`);
    } else if (onResponse && needsModelSetup) {
      let providerLabel = 'the configured model server';
      try { providerLabel = getProvider(vscode.workspace.getConfiguration('superintelligence').get<string>('modelProvider', '')).label; } catch { /* fallback */ }
      const guidance = embeddingsUnavailable
        ? 'The chat server is reachable, but it cannot create vectors for local RAG indexing. Keep this server for chat and configure a separate embedding server/model in the Models tab. For llama.cpp, run a second llama-server with --embeddings and a dedicated embedding model, then set Embedding provider to llama.cpp and enter that second server URL under Embedding endpoint. Alternatively, select another embedding provider. Then retry the task.'
        : providerMissing
          ? 'Choose a local LLM in the Models tab, set its endpoint and model, save the settings, and retry.'
          : endpointMissing
            ? 'The selected provider needs an API base URL. Enter the address shown by its local server in the Models tab, save, and retry.'
            : serverUnreachable
              ? `A local model provider (${providerLabel}) is selected, but its server did not respond. Check that the server is running, that the model has finished loading, and that its listening address and port match the Models tab. Use “Save and test chat server” there, then retry. This task did not produce edits.`
              : 'Check the configured model provider and retry the task.';
      onResponse(`Setup required: ${details}\n\n${guidance}`);
      vscode.window.showInformationMessage(embeddingsUnavailable
        ? 'Configure an embedding server in the Superintelligence Models tab, then retry.'
        : serverUnreachable
          ? 'The configured model server did not respond. Check its status and use “Save and test chat server” in Models.'
          : 'Configure the missing model provider details in the Superintelligence Models tab.');
    } else {
      vscode.window.showErrorMessage(`Superintelligence: ${details}`);
      onResponse?.(`Task failed: ${details}`);
    }
    output.appendLine(`[Error] ${String(error)}`);
  } finally {
    await Promise.all([...mcpSessions.values()].map(({ session }) => session.close()));
  }
}

async function captureLearning(
  context: vscode.ExtensionContext,
  folder: vscode.WorkspaceFolder,
  model: LocalModelClient,
  task: string,
  response: string,
  changedPaths: string[],
  editsApplied: boolean,
  testsPassed?: boolean
): Promise<void> {
  if (!vscode.workspace.getConfiguration('superintelligence').get<boolean>('selfLearningEnabled', true)) return;
  const rating = await vscode.window.showInformationMessage(
    'Help Superintelligence improve for this workspace?',
    'Helpful', 'Needs work', 'Skip'
  );
  if (rating !== 'Helpful' && rating !== 'Needs work') return;
  const note = await vscode.window.showInputBox({
    title: 'Improve future coding responses',
    prompt: 'What should Superintelligence remember for similar tasks? This stays in local workspace storage.',
    ignoreFocusOut: true
  });
  if (note === undefined) return;
  try {
    const [vector] = await model.embeddings([`${task}\n${note.trim()}`]);
    if (!vector) throw new Error('The embedding model returned no vector.');
    const storage = getStorage(context, folder);
    const example: LearningExample = {
      id: crypto.randomUUID(), task: task.slice(0, 5000), assistantSummary: response.slice(0, 3000),
      changedPaths: changedPaths.slice(0, 30), userNote: note.trim().slice(0, 2000),
      rating: rating === 'Helpful' ? 'helpful' : 'needs-work', editsApplied, testsPassed,
      createdAt: new Date().toISOString(), vector, embeddingModel: model.embeddingModelKey()
    };
    await storage.update(data => ({ ...data, learning: [...data.learning, example].slice(-100) }));
    vscode.window.showInformationMessage('Feedback saved locally and will guide relevant future tasks.');
  } catch (error) {
    vscode.window.showErrorMessage(`Could not save local learning feedback: ${String(error)}`);
  }
}

async function manageLearning(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder): Promise<void> {
  const storage = getStorage(context, folder);
  const data = await storage.load();
  if (!data.learning.length) { vscode.window.showInformationMessage('This workspace has no saved learning feedback.'); return; }
  const clearLabel = '$(trash) Clear all learned feedback';
  const selected = await vscode.window.showQuickPick([
    ...data.learning.slice().reverse().map(item => ({ label: `${item.rating === 'helpful' ? 'Helpful' : 'Needs work'} · ${item.task.slice(0, 90)}`, description: `${item.createdAt.slice(0, 10)} · ${item.testsPassed === undefined ? 'tests not recorded' : item.testsPassed ? 'tests passed' : 'tests failed'}`, item })),
    { label: clearLabel, description: `${data.learning.length} local feedback records` }
  ], { title: 'Learned coding feedback', placeHolder: 'Choose a record to inspect/delete or clear all' });
  if (!selected) return;
  if (selected.label === clearLabel) {
    const confirm = await vscode.window.showWarningMessage('Delete all learned feedback for this workspace?', { modal: true }, 'Delete all');
    if (confirm !== 'Delete all') return;
    await storage.update(current => ({ ...current, learning: [] }));
    vscode.window.showInformationMessage('Learned feedback cleared.');
    return;
  }
  if (!('item' in selected)) return;
  const detail = selected.item as LearningExample;
  const action = await vscode.window.showQuickPick(['Inspect', 'Delete'], { title: 'Learning record action' });
  if (action === 'Inspect') {
    await showMarkdown('Local learning record', `# ${detail.rating === 'helpful' ? 'Helpful' : 'Needs work'}\n\n**Task:** ${detail.task}\n\n**User guidance:** ${detail.userNote || '(none)'}\n\n**Changed files:** ${detail.changedPaths.join(', ') || '(none)'}\n\n**Edits applied:** ${detail.editsApplied ? 'yes' : 'no'}\n\n**Sandbox tests:** ${detail.testsPassed === undefined ? 'not recorded' : detail.testsPassed ? 'passed' : 'failed'}\n\n**Response summary:**\n\n${detail.assistantSummary}`);
  } else if (action === 'Delete') {
    await storage.update(current => ({ ...current, learning: current.learning.filter(item => item.id !== detail.id) }));
    vscode.window.showInformationMessage('Learning record deleted.');
  }
}

async function addMemory(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder, model: LocalModelClient): Promise<void> {
  const text = await vscode.window.showInputBox({ title: 'Add project memory', prompt: 'Enter a durable project fact or decision to remember.', ignoreFocusOut: true });
  if (!text?.trim()) return;
  const approve = await vscode.window.showInformationMessage('Save this fact in local project memory?', { modal: true }, 'Save memory');
  if (approve !== 'Save memory') return;
  const [vector] = await model.embeddings([text.trim()]);
  if (!vector) throw new Error('The embedding model returned no vector for the memory item.');
  const storage = getStorage(context, folder);
  const item: MemoryItem = { id: crypto.randomUUID(), text: text.trim(), createdAt: new Date().toISOString(), vector, embeddingModel: model.embeddingModelKey() };
  await storage.update(data => ({ ...data, memory: [...data.memory, item] }));
  vscode.window.showInformationMessage('Project memory saved locally.');
}

async function manageMemory(context: vscode.ExtensionContext, folder: vscode.WorkspaceFolder): Promise<void> {
  const storage = getStorage(context, folder);
  const data = await storage.load();
  if (!data.memory.length) { vscode.window.showInformationMessage('This workspace has no saved project memory.'); return; }
  const selected = await vscode.window.showQuickPick(data.memory.map(item => ({ label: item.text, description: item.createdAt.slice(0, 10), item })), { title: 'Project memory', placeHolder: 'Choose a memory to edit or delete' });
  if (!selected) return;
  const action = await vscode.window.showQuickPick(['Edit', 'Delete'], { title: 'Memory action' });
  if (action === 'Edit') {
    const text = await vscode.window.showInputBox({ title: 'Edit project memory', value: selected.item.text, ignoreFocusOut: true });
    if (!text?.trim()) return;
    const model = new LocalModelClient(context);
    const [vector] = await model.embeddings([text.trim()]);
    if (!vector) throw new Error('The embedding model returned no vector for the memory item.');
    const current = await storage.update(data => ({
      ...data,
      memory: data.memory.map(item => item.id === selected.item.id ? { ...item, text: text.trim(), vector, embeddingModel: model.embeddingModelKey() } : item)
    }));
    void current;
    vscode.window.showInformationMessage('Project memory updated.');
  } else if (action === 'Delete') {
    const confirm = await vscode.window.showWarningMessage('Delete this project memory item?', { modal: true }, 'Delete');
    if (confirm !== 'Delete') return;
    await storage.update(data => ({ ...data, memory: data.memory.filter(item => item.id !== selected.item.id) }));
    vscode.window.showInformationMessage('Project memory deleted.');
  }
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel('Superintelligence');
  context.subscriptions.push(previewEmitter);
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(previewScheme, {
    onDidChange: previewEmitter.event,
    provideTextDocumentContent: uri => previewContents.get(uri.toString()) ?? ''
  }));
  const markDirty = (uri: vscode.Uri) => {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) dirtyIndexes.add(folder.uri.toString());
  };
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(document => markDirty(document.uri)));
  context.subscriptions.push(vscode.workspace.onDidCreateFiles(event => event.files.forEach(markDirty)));
  context.subscriptions.push(vscode.workspace.onDidDeleteFiles(event => event.files.forEach(markDirty)));
  context.subscriptions.push(vscode.workspace.onDidRenameFiles(event => event.files.forEach(file => { markDirty(file.oldUri); markDirty(file.newUri); })));
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
    watcher.onDidCreate(markDirty);
    watcher.onDidChange(markDirty);
    watcher.onDidDelete(markDirty);
    context.subscriptions.push(watcher);
  }
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(event => {
    for (const folder of event.added) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
      watcher.onDidCreate(markDirty);
      watcher.onDidChange(markDirty);
      watcher.onDidDelete(markDirty);
      context.subscriptions.push(watcher);
    }
  }));
  const model = new LocalModelClient(context);
  context.subscriptions.push(output);
  const register = (name: string, handler: (...args: any[]) => any) => context.subscriptions.push(vscode.commands.registerCommand(name, handler));
  let activeTaskController: AbortController | undefined;
  const panel = new SuperintelligencePanel({
    startTask: async (prompt, sessionId, callbacks, editFromIndex) => {
      const folder = await ensureWorkspaceFolder();
      if (!folder) { callbacks.respond('Workspace required: select a project folder to start a coding task.'); return []; }
      const storage = getStorage(context, folder);
      const initialData = await storage.load();
      const existingSession = initialData.sessions.find(candidate => candidate.id === sessionId);
      const allMessages = existingSession?.messages ?? [];
      const hasEditIndex = typeof editFromIndex === 'number' && Number.isInteger(editFromIndex) && editFromIndex >= 0 && editFromIndex < allMessages.length;
      const conversationHistory = hasEditIndex ? allMessages.slice(0, editFromIndex) : allMessages;
      activeTaskController?.abort();
      const controller = new AbortController();
      activeTaskController = controller;
      let taskResponse = '';
      const collectedSteps: string[] = [];
      let collectedPlan: AgentPlanStep[] | undefined;
      let collectedEdits: Array<{ path: string; operation: string; lines: number; applied: boolean }> | undefined;
      try {
        await runTask(context, folder, model, {
          promptValue: prompt,
          conversationHistory,
          signal: controller.signal,
          onStep: text => {
            if (collectedSteps[collectedSteps.length - 1] !== text) collectedSteps.push(text);
            callbacks.step(text);
          },
          onPlan: steps => {
            collectedPlan = steps;
            callbacks.plan(steps);
          },
          onEdits: items => {
            collectedEdits = items;
            callbacks.edits(items);
          },
          onResponse: text => { taskResponse = text; callbacks.respond(text); }
        });
      } finally {
        if (activeTaskController === controller) activeTaskController = undefined;
      }
      if (taskResponse && !taskResponse.startsWith('Setup required:') && !taskResponse.startsWith('Workspace required:')) {
        const updated = await storage.update(data => {
          const item: TaskHistoryItem = {
            id: crypto.randomUUID(),
            prompt: prompt.slice(0, 10000),
            response: taskResponse.slice(0, 30000),
            steps: collectedSteps.slice(-40),
            plan: collectedPlan,
            edits: collectedEdits,
            createdAt: new Date().toISOString()
          };
          const history = [...data.history, item].slice(-100);
          const sessions = [...data.sessions];
          const existingIndex = sessions.findIndex(candidate => candidate.id === sessionId);
          if (existingIndex >= 0) {
            const existing = sessions[existingIndex]!;
            const baseMessages = hasEditIndex ? existing.messages.slice(0, editFromIndex) : existing.messages;
            sessions[existingIndex] = {
              ...existing,
              title: existing.title === 'New chat' || (hasEditIndex && editFromIndex === 0) ? prompt.slice(0, 80) : existing.title,
              updatedAt: item.createdAt,
              messages: [...baseMessages, item]
            };
          } else {
            sessions.push({ id: sessionId || crypto.randomUUID(), title: prompt.slice(0, 80), createdAt: item.createdAt, updatedAt: item.createdAt, messages: [item] });
          }
          return { ...data, history, sessions: sessions.slice(-100) };
        });
        return updated.sessions;
      }
      return (await storage.load()).sessions;
    },
    cancelTask: () => {
      activeTaskController?.abort();
    },
    openFile: async relativePath => {
      const folder = activeFolder();
      if (!folder) return;
      const uri = await verifyWorkspaceTarget(folder, relativePath, true);
      if (!uri) return;
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, { preview: false });
      } catch { /* file may have been deleted */ }
    },
    command: async id => { await vscode.commands.executeCommand(id); },
    sessions: async () => {
      const folder = activeFolder();
      return folder ? (await getStorage(context, folder).load()).sessions : [];
    },
    createSession: async () => {
      const folder = await ensureWorkspaceFolder();
      if (!folder) throw new Error('Open a workspace folder before creating a chat.');
      const storage = getStorage(context, folder);
      const now = new Date().toISOString();
      const session: ChatSession = { id: crypto.randomUUID(), title: 'New chat', createdAt: now, updatedAt: now, messages: [] };
      await storage.update(data => ({ ...data, sessions: [...data.sessions, session].slice(-100) }));
      return session;
    },
    files: async query => {
      const folder = activeFolder();
      if (!folder) return [];
      const gitignoreUri = vscode.Uri.joinPath(folder.uri, '.gitignore');
      let rules: string[] = [];
      try { rules = Buffer.from(await vscode.workspace.fs.readFile(gitignoreUri)).toString('utf8').split(/\r?\n/); } catch { /* optional */ }
      const pattern = query.trim() ? `**/*${query.trim().replace(/[\\*?[\]{}]/g, '\\$&')}*` : '**/*';
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, pattern), excludedGlob, 300);
      return files.map(uri => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'))
        .filter(relative => !!validRelativePath(folder, relative) && !ignoredByRootGitignore(relative, rules)).slice(0, 80);
    },
    clearHistory: async () => {
      const folder = activeFolder();
      if (!folder) return;
      await getStorage(context, folder).update(data => ({ ...data, history: [], sessions: [] }));
    },
    mcpServers: async () => {
      const folder = activeFolder();
      return folder ? (await getStorage(context, folder).load()).mcpServers : [];
    },
    addMcpServer: async (rawName, rawUrl) => {
      const folder = activeFolder();
      if (!folder) throw new Error('Open a workspace folder before adding MCP servers.');
      const name = rawName.trim().slice(0, 80);
      if (!name) throw new Error('Enter an MCP server name.');
      const url = validateMcpUrl(rawUrl);
      const storage = getStorage(context, folder);
      await storage.update(data => {
        if (data.mcpServers.length >= 20) throw new Error('This workspace already has 20 MCP server entries.');
        const baseId = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'mcp-server';
        let id = baseId;
        let suffix = 2;
        while (data.mcpServers.some(server => server.id === id)) id = `${baseId}-${suffix++}`;
        return { ...data, mcpServers: [...data.mcpServers, { id, name, url, enabled: false }] };
      });
    },
    removeMcpServer: async id => {
      const folder = activeFolder();
      if (!folder) return false;
      const confirm = await vscode.window.showWarningMessage('Remove this MCP server from the current workspace?', { modal: true }, 'Remove server');
      if (confirm !== 'Remove server') return false;
      await getStorage(context, folder).update(data => ({ ...data, mcpServers: data.mcpServers.filter(server => server.id !== id) }));
      await context.secrets.delete(mcpSecretKey(folder, id));
      return true;
    },
    toggleMcpServer: async (id, enabled) => {
      const folder = activeFolder();
      if (!folder) return;
      await getStorage(context, folder).update(data => ({
        ...data,
        mcpServers: data.mcpServers.map(server => server.id === id ? { ...server, enabled } : server)
      }));
    },
    setMcpToken: async id => {
      const folder = activeFolder();
      if (!folder) return false;
      const data = await getStorage(context, folder).load();
      const server = data.mcpServers.find(candidate => candidate.id === id);
      if (!server) throw new Error('MCP server no longer exists.');
      const value = await vscode.window.showInputBox({ title: `${server.name} bearer token`, prompt: 'Stored securely in VS Code SecretStorage. Leave empty to clear the saved token.', password: true, ignoreFocusOut: true });
      if (value === undefined) return false;
      const key = mcpSecretKey(folder, id);
      if (value.trim()) await context.secrets.store(key, value.trim());
      else await context.secrets.delete(key);
      return true;
    },
    testMcpServer: async id => {
      const folder = activeFolder();
      if (!folder) throw new Error('Open a workspace folder first.');
      const data = await getStorage(context, folder).load();
      const server = data.mcpServers.find(candidate => candidate.id === id);
      if (!server) throw new Error('MCP server no longer exists.');
      const session = await createMcpSession(context, mcpWorkspaceKey(folder), server);
      try { return (await session.listTools()).map(tool => tool.name); }
      finally { await session.close(); }
    }
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('superintelligence.panel', panel, { webviewOptions: { retainContextWhenHidden: true } }));
  register('superintelligence.open', async () => { await vscode.commands.executeCommand('workbench.view.extension.superintelligence'); });
  register('superintelligence.ask', async () => {
    const folder = activeFolder();
    if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; }
    activeTaskController?.abort();
    const controller = new AbortController();
    activeTaskController = controller;
    try { await runTask(context, folder, model, { signal: controller.signal }); }
    finally { if (activeTaskController === controller) activeTaskController = undefined; }
  });
  register('superintelligence.index', async () => { const folder = activeFolder(); if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; } try { const count = await index(context, folder, model, true); vscode.window.showInformationMessage(`Indexed ${count} code sections locally.`); } catch (e) { vscode.window.showErrorMessage(`Indexing failed: ${String(e)}`); } });
  register('superintelligence.profile', async () => { const folder = activeFolder(); if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; } await showMarkdown('Superintelligence workspace profile', `# Workspace profile\n\n${formatProfile(await workspaceProfile(context, folder))}`); });
  register('superintelligence.memory', async () => { const folder = activeFolder(); if (folder) await manageMemory(context, folder); else vscode.window.showWarningMessage('Open a workspace folder first.'); });
  register('superintelligence.learning', async () => { const folder = activeFolder(); if (folder) await manageLearning(context, folder); else vscode.window.showWarningMessage('Open a workspace folder first.'); });
  register('superintelligence.addMemory', async () => { const folder = activeFolder(); if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; } try { await addMemory(context, folder, model); } catch (e) { vscode.window.showErrorMessage(`Could not save memory: ${String(e)}`); } });
  register('superintelligence.setChatApiKey', async () => {
    let provider: ReturnType<typeof getProvider>;
    try { provider = getProvider(vscode.workspace.getConfiguration('superintelligence').get<string>('modelProvider', '')); }
    catch (e) { vscode.window.showInformationMessage(String(e)); return; }
    const value = await vscode.window.showInputBox({ title: `${provider.label} API key`, prompt: 'Stored securely in VS Code SecretStorage. Leave empty to clear the saved key.', password: true, ignoreFocusOut: true });
    if (value === undefined) return;
    await model.setApiKey('chat', value.trim());
    vscode.window.showInformationMessage(value.trim() ? `API key saved securely for ${provider.label}.` : `Saved API key cleared for ${provider.label}.`);
  });
  register('superintelligence.setEmbeddingApiKey', async () => {
    const cfg = vscode.workspace.getConfiguration('superintelligence');
    const configured = cfg.get<string>('embeddingProvider', 'same');
    let provider: ReturnType<typeof getProvider>;
    try { provider = getProvider(configured === 'same' ? cfg.get<string>('modelProvider', '') : configured); }
    catch (e) { vscode.window.showInformationMessage(String(e)); return; }
    const value = await vscode.window.showInputBox({ title: `${provider.label} embedding API key`, prompt: 'Stored securely in VS Code SecretStorage. Leave empty to clear the saved key.', password: true, ignoreFocusOut: true });
    if (value === undefined) return;
    await model.setApiKey('embedding', value.trim());
    vscode.window.showInformationMessage(value.trim() ? `Embedding API key saved securely for ${provider.label}.` : `Saved embedding API key cleared for ${provider.label}.`);
  });
  const fetchChatModels = async () => {
    try {
      const provider = getProvider(vscode.workspace.getConfiguration('superintelligence').get<string>('modelProvider', ''));
      const names = await model.listModels('chat');
      if (!names.length) { vscode.window.showInformationMessage(`Connected to ${provider.label}; no models were returned. Start/load a model in the server, then fetch the list again.`); return; }
      const selected = await vscode.window.showQuickPick(names.map(label => ({ label })), { title: `${provider.label} models`, placeHolder: 'Choose a model for chat and coding tasks' });
      if (!selected) return;
      await vscode.workspace.getConfiguration('superintelligence').update('chatModel', selected.label, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Connected to ${provider.label}; chat model set to ${selected.label}.`);
    } catch (e) { vscode.window.showErrorMessage(`Provider check failed: ${String(e)}`); }
  };
  register('superintelligence.testChatConnection', async () => {
    try {
      const provider = getProvider(vscode.workspace.getConfiguration('superintelligence').get<string>('modelProvider', ''));
      const names = await model.listModels('chat');
      vscode.window.showInformationMessage(names.length
        ? `Connected to ${provider.label} at ${model.chatServerEndpoint()}. Server returned ${names.length} model(s): ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}`
        : `Connected to ${provider.label} at ${model.chatServerEndpoint()}. The server returned no model list; confirm that a model is loaded.`);
    } catch (e) {
      vscode.window.showErrorMessage(`Chat server test failed: ${String(e)}`);
      output.appendLine(`[Server test failed] ${String(e)}`);
    }
  });
  register('superintelligence.testChatProvider', fetchChatModels);
  register('superintelligence.fetchModels', fetchChatModels);
  register('superintelligence.testEmbeddingProvider', async () => {
    try {
      const cfg = vscode.workspace.getConfiguration('superintelligence');
      const id = cfg.get<string>('embeddingProvider', 'same') === 'same' ? cfg.get<string>('modelProvider', '') : cfg.get<string>('embeddingProvider', '');
      const provider = getProvider(id);
      const embeddingModel = cfg.get<string>('embeddingModel', 'nomic-embed-text');
      await model.embeddings(['Superintelligence local embedding connectivity check']);
      vscode.window.showInformationMessage(`Connected to ${provider.label}; embedding model “${embeddingModel}” returned a vector.`);
    } catch (e) { vscode.window.showErrorMessage(`Embedding provider check failed. Confirm the configured embedding model supports the embeddings API: ${String(e)}`); }
  });
  register('superintelligence.fetchEmbeddingModels', async () => {
    try {
      const cfg = vscode.workspace.getConfiguration('superintelligence');
      const configured = cfg.get<string>('embeddingProvider', 'same');
      const provider = getProvider(configured === 'same' ? cfg.get<string>('modelProvider', '') : configured);
      const names = await model.listModels('embedding');
      if (!names.length) {
        vscode.window.showInformationMessage(`${provider.label} returned no model list. Set the embedding model manually; some local servers do not expose model discovery for embeddings.`);
        return;
      }
      const selected = await vscode.window.showQuickPick(names.map(label => ({ label })), { title: `${provider.label} embedding models`, placeHolder: 'Choose a model that supports embeddings' });
      if (!selected) return;
      await cfg.update('embeddingModel', selected.label, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Embedding model set to ${selected.label}.`);
    } catch (e) { vscode.window.showErrorMessage(`Could not fetch embedding models: ${String(e)}`); }
  });
  register('superintelligence.runCommand', async () => {
    const folder = activeFolder();
    if (!folder) { vscode.window.showWarningMessage('Open a workspace folder first.'); return; }
    const command = await vscode.window.showInputBox({ title: 'Run in disposable sandbox', prompt: 'Enter a project command to run inside the configured container.', ignoreFocusOut: true });
    if (!command?.trim()) return;
    const confirm = await vscode.window.showWarningMessage(`Run this command in a disposable container copy?\n\n${command}`, { modal: true }, 'Run in sandbox');
    if (confirm !== 'Run in sandbox') return;
    output.show(true);
    try { await runInSandbox(folder, command, 'user-requested command', output); }
    catch (e) { output.appendLine(`[Sandbox error] ${String(e)}`); vscode.window.showErrorMessage(`Sandboxed command did not run: ${String(e)}`); }
  });
}

export function deactivate(): void { /* no background processes */ }
