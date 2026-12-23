import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { providers } from './providers';
import { AgentPlanStep, ChatSession, McpServerConfig } from './types';

export interface PanelActions {
  startTask(
    prompt: string,
    sessionId: string,
    callbacks: {
      step: (text: string) => void;
      plan: (steps: AgentPlanStep[]) => void;
      edits: (items: Array<{ path: string; operation: string; lines: number; applied: boolean }>) => void;
      respond: (text: string) => void;
    },
    editFromIndex?: number
  ): Promise<ChatSession[] | void>;
  cancelTask(): void;
  openFile(relativePath: string): Promise<void>;
  command(id: string): Promise<void>;
  sessions(): Promise<ChatSession[]>;
  createSession(): Promise<ChatSession>;
  files(query: string): Promise<string[]>;
  clearHistory(): Promise<void>;
  mcpServers(): Promise<McpServerConfig[]>;
  addMcpServer(name: string, url: string): Promise<void>;
  removeMcpServer(id: string): Promise<boolean>;
  toggleMcpServer(id: string, enabled: boolean): Promise<void>;
  setMcpToken(id: string): Promise<boolean>;
  testMcpServer(id: string): Promise<string[]>;
}

const settingKeys = [
  'modelProvider', 'modelEndpoint', 'chatModel', 'embeddingProvider', 'embeddingEndpoint', 'embeddingModel',
  'maxIndexedFileBytes', 'maxAgentSteps', 'sandboxRuntime', 'sandboxImage', 'sandboxNetwork', 'selfLearningEnabled'
] as const;

export class SuperintelligencePanel implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private runningTask = false;
  private viewDisposables: vscode.Disposable[] = [];

  constructor(private readonly actions: PanelActions) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.viewDisposables.forEach(item => item.dispose());
    this.viewDisposables = [];
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.html = this.html(view.webview);
    this.viewDisposables.push(
      view.webview.onDidReceiveMessage(message => {
        void this.receive(message).catch(error => {
          if (typeof message?.type === 'string' && message.type.startsWith('mcp')) {
            this.view?.webview.postMessage({ type: 'mcpStatus', text: `MCP action failed: ${String(error)}` });
          } else if (message?.type === 'saveModelSettings' || message?.type === 'settingUpdate') {
            this.view?.webview.postMessage({ type: 'modelStatus', text: `Could not save model settings: ${String(error)}` });
          } else {
            const text = `Panel action failed: ${String(error)}`;
            this.view?.webview.postMessage({ type: 'taskResult', text });
            this.view?.webview.postMessage({ type: 'taskFinished' });
          }
        });
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (event.affectsConfiguration('superintelligence')) {
          void this.view?.webview.postMessage({ type: 'settings', values: this.readSettings() });
        }
      }),
      view.onDidDispose(() => {
        this.viewDisposables.forEach(item => item.dispose());
        this.viewDisposables = [];
        if (this.view === view) this.view = undefined;
      })
    );
    view.webview.postMessage({ type: 'settings', values: this.readSettings() });
  }

  private readSettings(): Record<string, unknown> {
    const config = vscode.workspace.getConfiguration('superintelligence');
    return Object.fromEntries(settingKeys.map(key => [key, config.get(key)]));
  }

  private async receive(message: { type?: string; prompt?: string; sessionId?: string; editFromIndex?: number; query?: string; path?: string; key?: string; value?: unknown; settings?: Record<string, unknown>; testChatConnection?: boolean; command?: string; serverId?: string; name?: string; url?: string; enabled?: boolean }): Promise<void> {
    if (message.type === 'ready') {
      this.view?.webview.postMessage({ type: 'settings', values: this.readSettings() });
      this.view?.webview.postMessage({ type: 'sessions', items: await this.actions.sessions() });
      this.view?.webview.postMessage({ type: 'mcpServers', items: await this.actions.mcpServers() });
    } else if (message.type === 'startTask' && typeof message.prompt === 'string' && message.prompt.trim()) {
      if (this.runningTask) return;
      this.runningTask = true;
      this.view?.webview.postMessage({ type: 'taskStatus', text: '[Analyze] Gathering workspace context…' });
      let updatedSessions: ChatSession[] | void = undefined;
      try {
        const sessionId = typeof message.sessionId === 'string' ? message.sessionId : '';
        const editFromIndex = typeof message.editFromIndex === 'number' ? message.editFromIndex : undefined;
        updatedSessions = await this.actions.startTask(message.prompt.trim(), sessionId, {
          step: text => this.view?.webview.postMessage({ type: 'taskStatus', text }),
          plan: steps => this.view?.webview.postMessage({ type: 'taskPlan', steps }),
          edits: items => this.view?.webview.postMessage({ type: 'taskEdits', items }),
          respond: text => this.view?.webview.postMessage({ type: 'taskResult', text })
        }, editFromIndex);
      } finally {
        this.runningTask = false;
        this.view?.webview.postMessage({ type: 'taskFinished' });
        try { this.view?.webview.postMessage({ type: 'sessions', items: Array.isArray(updatedSessions) ? updatedSessions : await this.actions.sessions() }); }
        catch { /* task result remains visible even if local history cannot be read */ }
      }
    } else if (message.type === 'cancelTask') {
      this.actions.cancelTask();
    } else if (message.type === 'openFile' && typeof message.path === 'string') {
      await this.actions.openFile(message.path);
    } else if (message.type === 'settingUpdate' && typeof message.key === 'string' && (settingKeys as readonly string[]).includes(message.key)) {
      const key = message.key as typeof settingKeys[number];
      const providersIds = providers.map(provider => provider.id);
      const valid = key === 'modelProvider' ? message.value === '' || providersIds.includes(String(message.value) as typeof providers[number]['id'])
        : key === 'embeddingProvider' ? message.value === 'same' || providersIds.includes(String(message.value) as typeof providers[number]['id'])
        : key === 'sandboxRuntime' ? message.value === 'docker' || message.value === 'podman'
        : key === 'sandboxNetwork' ? message.value === 'bridge' || message.value === 'none'
        : key === 'selfLearningEnabled' ? typeof message.value === 'boolean'
        : key === 'maxIndexedFileBytes' ? typeof message.value === 'number' && Number.isInteger(message.value) && message.value >= 1000 && message.value <= 2000000
        : key === 'maxAgentSteps' ? typeof message.value === 'number' && Number.isInteger(message.value) && message.value >= 1 && message.value <= 30
        : typeof message.value === 'string' && message.value.length <= 2000;
      if (!valid) return;
      await vscode.workspace.getConfiguration('superintelligence').update(key, message.value, vscode.ConfigurationTarget.Workspace);
      this.view?.webview.postMessage({ type: 'settingSaved', key });
      this.view?.webview.postMessage({ type: 'modelStatus', text: `${key} saved to workspace settings.` });
    } else if (message.type === 'command' && typeof message.command === 'string') {
      const allowed = new Set(['superintelligence.testChatProvider', 'superintelligence.testChatConnection', 'superintelligence.fetchModels', 'superintelligence.setChatApiKey', 'superintelligence.testEmbeddingProvider', 'superintelligence.fetchEmbeddingModels', 'superintelligence.setEmbeddingApiKey', 'superintelligence.index', 'superintelligence.profile', 'superintelligence.runCommand', 'superintelligence.addMemory', 'superintelligence.memory', 'superintelligence.learning']);
      if (allowed.has(message.command)) await this.actions.command(message.command);
    } else if (message.type === 'saveModelSettings' && message.settings) {
      const modelKeys = ['modelProvider', 'modelEndpoint', 'chatModel', 'embeddingProvider', 'embeddingEndpoint', 'embeddingModel'] as const;
      const providersIds = providers.map(provider => provider.id);
      for (const key of modelKeys) {
        const value = message.settings[key];
        if (typeof value !== 'string' || value.length > 2000) throw new Error(`Invalid value for ${key}.`);
        if (key === 'modelProvider' && value !== '' && !providersIds.includes(value as typeof providers[number]['id'])) throw new Error('Choose a supported chat provider.');
        if (key === 'embeddingProvider' && value !== 'same' && !providersIds.includes(value as typeof providers[number]['id'])) throw new Error('Choose a supported embedding provider.');
        await vscode.workspace.getConfiguration('superintelligence').update(key, value, vscode.ConfigurationTarget.Workspace);
      }
      this.view?.webview.postMessage({ type: 'modelStatus', text: 'Chat and embedding server settings saved to this workspace.' });
      if (message.testChatConnection) await this.actions.command('superintelligence.testChatConnection');
    } else if (message.type === 'clearHistory') {
      const confirm = await vscode.window.showWarningMessage('Clear saved chat history for this workspace?', { modal: true }, 'Clear history');
      if (confirm !== 'Clear history') return;
      await this.actions.clearHistory();
      this.view?.webview.postMessage({ type: 'sessions', items: [] });
    } else if (message.type === 'newSession') {
      const session = await this.actions.createSession();
      this.view?.webview.postMessage({ type: 'sessionCreated', session });
      this.view?.webview.postMessage({ type: 'sessions', items: await this.actions.sessions() });
    } else if (message.type === 'fileSearch' && typeof message.query === 'string') {
      this.view?.webview.postMessage({ type: 'fileSuggestions', query: message.query, items: await this.actions.files(message.query) });
    } else if (message.type === 'mcpRefresh') {
      this.view?.webview.postMessage({ type: 'mcpServers', items: await this.actions.mcpServers() });
    } else if (message.type === 'mcpAdd' && typeof message.name === 'string' && typeof message.url === 'string') {
      await this.actions.addMcpServer(message.name, message.url);
      this.view?.webview.postMessage({ type: 'mcpServers', items: await this.actions.mcpServers() });
      this.view?.webview.postMessage({ type: 'mcpStatus', text: 'MCP server added. Use Test to inspect its tools before enabling it.' });
    } else if (message.type === 'mcpRemove' && typeof message.serverId === 'string') {
      const removed = await this.actions.removeMcpServer(message.serverId);
      this.view?.webview.postMessage({ type: 'mcpServers', items: await this.actions.mcpServers() });
      this.view?.webview.postMessage({ type: 'mcpStatus', text: removed ? 'MCP server removed.' : 'Removal cancelled.' });
    } else if (message.type === 'mcpToggle' && typeof message.serverId === 'string' && typeof message.enabled === 'boolean') {
      await this.actions.toggleMcpServer(message.serverId, message.enabled);
      this.view?.webview.postMessage({ type: 'mcpServers', items: await this.actions.mcpServers() });
    } else if (message.type === 'mcpToken' && typeof message.serverId === 'string') {
      const saved = await this.actions.setMcpToken(message.serverId);
      this.view?.webview.postMessage({ type: 'mcpStatus', text: saved ? 'Bearer token saved securely for this workspace.' : 'Token setup cancelled.' });
    } else if (message.type === 'mcpTest' && typeof message.serverId === 'string') {
      const tools = await this.actions.testMcpServer(message.serverId);
      this.view?.webview.postMessage({ type: 'mcpStatus', text: tools.length ? `Connected: ${tools.length} tool(s)\n${tools.join('\n')}` : 'Connected, but this server did not list any tools.' });
    }
  }

  private html(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(24).toString('base64url');
    const providersHtml = `<option value="">Not configured</option>${providers.map(p => `<option value="${p.id}">${p.label}</option>`).join('')}`;
    const embeddingsHtml = `<option value="same">Same as chat provider</option>${providers.map(p => `<option value="${p.id}">${p.label}</option>`).join('')}`;
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
      :root{color-scheme:light dark;--si-border:var(--vscode-panel-border,rgba(128,128,128,.22));--si-surface:var(--vscode-editorWidget-background,var(--vscode-sideBar-background));--si-muted:var(--vscode-descriptionForeground);--si-accent:var(--vscode-focusBorder,#4f8cff)}
      *{box-sizing:border-box}
      html,body{height:100%;margin:0;padding:0;font-family:var(--vscode-font-family);color:var(--vscode-foreground);font-size:var(--vscode-font-size);background:var(--vscode-sideBar-background)}
      body{display:flex;flex-direction:column;overflow:hidden}
      p{color:var(--si-muted);line-height:1.45;margin:0 0 8px}
      .topbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px 6px;border-bottom:1px solid var(--si-border);flex-shrink:0}
      .brand{display:flex;align-items:center;gap:7px;font-weight:600;font-size:13px;letter-spacing:.01em}
      .brand-mark{width:16px;height:16px;flex-shrink:0;color:var(--si-accent);filter:drop-shadow(0 0 6px var(--si-accent))}
      .model-pill{font-size:11px;padding:3px 8px;border-radius:999px;border:1px solid var(--si-border);background:var(--si-surface);color:var(--si-muted);cursor:pointer;max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .model-pill:hover{color:var(--vscode-foreground);border-color:var(--si-accent)}
      .tabs{display:flex;gap:2px;overflow-x:auto;padding:4px 10px;border-bottom:1px solid var(--si-border);background:var(--vscode-sideBar-background);flex-shrink:0}
      .tabs::-webkit-scrollbar{height:3px}
      .tab{white-space:nowrap;border:0;border-radius:6px;background:transparent;color:var(--si-muted);padding:5px 8px;font-size:12px;cursor:pointer;transition:background .15s,color .15s}
      .tab:hover{color:var(--vscode-foreground);background:var(--vscode-list-hoverBackground)}
      .tab[aria-selected=true]{background:var(--vscode-button-secondaryBackground);color:var(--vscode-foreground);font-weight:600}
      .pane{display:none;flex:1;min-height:0;overflow-y:auto;padding:10px 12px 16px}
      .pane.active{display:block}
      #chat.pane.active{display:flex;flex-direction:column;padding:8px 12px 12px;overflow:hidden}
      .session-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:6px;flex-shrink:0}
      .session-title{font-size:12px;font-weight:600;color:var(--si-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .chatLog{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:4px 2px 12px;scroll-behavior:smooth}
      .empty-hero{margin:auto 0;padding:16px 12px;border:1px dashed var(--si-border);border-radius:10px;background:var(--si-surface);text-align:center}
      .empty-hero h3{margin:0 0 6px;font-size:14px}
      .starter-grid{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:10px}
      .chip{font:inherit;font-size:11.5px;padding:5px 9px;border-radius:999px;border:1px solid var(--si-border);background:transparent;color:var(--vscode-foreground);cursor:pointer}
      .chip:hover{background:var(--vscode-list-hoverBackground);border-color:var(--si-accent)}
      .bubble{border-radius:10px;padding:10px 12px;line-height:1.5;max-width:100%;overflow-wrap:anywhere}
      .bubble.user{background:var(--vscode-textBlockQuote-background);border:1px solid var(--si-border);border-left:3px solid var(--si-accent);align-self:stretch}
      .bubble.assistant{background:var(--si-surface);border:1px solid var(--si-border)}
      .bubble-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;font-size:11px;font-weight:600;color:var(--si-muted);text-transform:uppercase;letter-spacing:.04em}
      .steps-box{margin-bottom:8px;border:1px solid var(--si-border);border-radius:7px;background:var(--vscode-sideBar-background);font-size:12px}
      .steps-box summary{cursor:pointer;padding:5px 8px;color:var(--si-muted);font-weight:500;user-select:none;display:flex;align-items:center;gap:6px}
      .steps-list{list-style:none;margin:0;padding:4px 8px 8px;color:var(--si-muted);display:flex;flex-direction:column;gap:4px;font-size:11.5px}
      .step-row{display:flex;align-items:flex-start;gap:6px}
      .phase-pill{font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;border:1px solid var(--si-border);text-transform:uppercase;letter-spacing:.03em;flex-shrink:0;background:var(--si-surface);color:var(--vscode-foreground)}
      .phase-pill.edit{border-color:#d97706;color:#f59e0b}
      .phase-pill.run{border-color:#16a34a;color:#4ade80}
      .phase-pill.plan{border-color:#8b5cf6;color:#a78bfa}
      .phase-pill.review{border-color:#eab308;color:#facc15}
      .msg-edit-box{width:100%;min-height:56px;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--si-accent);border-radius:6px;padding:6px;resize:vertical;margin-bottom:6px}
      .icon-btn{border:1px solid var(--si-border);background:transparent;color:var(--si-muted);border-radius:4px;padding:1px 6px;font-size:10.5px;cursor:pointer;text-transform:none;letter-spacing:0}
      .icon-btn:hover{color:var(--vscode-foreground);border-color:var(--si-accent)}
      .plan-box{margin-bottom:8px;border:1px solid var(--si-border);border-radius:7px;background:var(--vscode-sideBar-background);padding:6px 9px;font-size:12px}
      .plan-title{font-size:11px;font-weight:600;color:var(--si-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px}
      .plan-item{display:flex;align-items:center;gap:6px;padding:2px 0;font-size:11.5px}
      .plan-icon{width:14px;text-align:center;flex-shrink:0}
      .plan-item.done{color:var(--si-muted);text-decoration:line-through}
      .plan-item.in_progress{color:var(--vscode-foreground);font-weight:600}
      .plan-item.failed{color:var(--vscode-errorForeground,#f48771)}
      .edits-box{margin-top:8px;border:1px solid var(--si-border);border-radius:7px;background:var(--vscode-sideBar-background);padding:6px 9px;display:flex;flex-direction:column;gap:4px}
      .edit-row{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px}
      .edit-link{border:0;background:transparent;color:var(--vscode-textLink-foreground,var(--si-accent));cursor:pointer;padding:2px 0;text-align:left;font:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .edit-link:hover{text-decoration:underline}
      .badge{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--si-border);color:var(--si-muted);flex-shrink:0}
      .pulse{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--si-accent);animation:siPulse 1.2s infinite ease-in-out}
      @keyframes siPulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.15)}}
      .md-body p{margin:0 0 8px;color:var(--vscode-foreground)}.md-body p:last-child{margin-bottom:0}
      .md-body h1,.md-body h2,.md-body h3{margin:10px 0 5px;font-size:13.5px;font-weight:600}
      .md-body ul{margin:4px 0 8px;padding-left:18px}
      .md-body li{margin:2px 0}
      .md-body code{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;padding:1px 4px;border-radius:4px;background:var(--vscode-textCodeBlock-background,rgba(128,128,128,.16))}
      .md-body pre{margin:6px 0;padding:8px 10px;border-radius:7px;background:var(--vscode-textCodeBlock-background,rgba(0,0,0,.22));border:1px solid var(--si-border);overflow-x:auto;position:relative}
      .md-body pre code{background:transparent;padding:0;display:block;white-space:pre}
      .copy-btn{position:absolute;top:5px;right:6px;font-size:10.5px;padding:2px 6px;border-radius:4px;border:1px solid var(--si-border);background:var(--si-surface);color:var(--si-muted);cursor:pointer}
      .copy-btn:hover{color:var(--vscode-foreground)}
      .md-body hr{border:0;border-top:1px solid var(--si-border);margin:8px 0}
      .composer{border:1px solid var(--si-border);border-radius:10px;background:var(--si-surface);padding:8px;flex-shrink:0;position:relative}
      .composer:focus-within{border-color:var(--si-accent)}
      .composer textarea{width:100%;min-height:62px;max-height:180px;border:0;background:transparent;color:var(--vscode-input-foreground);font:inherit;resize:vertical;padding:2px 2px 6px;outline:none}
      .composer-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:6px;border-top:1px solid var(--si-border);flex-wrap:wrap}
      .composer-opts{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--si-muted)}
      .composer-opts label{display:inline-flex;align-items:center;gap:5px;margin:0;font-weight:400;cursor:pointer}
      .composer-actions{display:flex;align-items:center;gap:6px}
      .suggestions{display:none;max-height:160px;overflow:auto;border:1px solid var(--si-border);border-radius:7px;background:var(--vscode-sideBar-background);margin-bottom:6px}
      .suggestions.open{display:block}
      .suggestions button{display:block;width:100%;text-align:left;padding:6px 8px;border:0;color:var(--vscode-foreground);background:transparent;cursor:pointer;font-size:12px}
      .suggestions button:hover{background:var(--vscode-list-hoverBackground)}
      .card{border:1px solid var(--si-border);border-radius:8px;background:var(--si-surface);padding:10px 11px;margin-bottom:10px}
      label{display:block;font-weight:600;font-size:12px;margin:10px 0 4px}
      input,select{width:100%;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--si-border));padding:6px 8px;border-radius:5px}
      button.action{font:inherit;font-size:12px;padding:5px 10px;border:1px solid var(--vscode-button-border,transparent);border-radius:6px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);cursor:pointer}
      button.action:disabled{opacity:.55;cursor:default}
      button.secondary{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
      button.mini{font-size:11px;padding:3px 8px}
      .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
      .note{font-size:11.5px;color:var(--si-muted)}
      .status{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;padding:8px;border-radius:6px;background:var(--vscode-textBlockQuote-background);border-left:2px solid var(--si-accent);min-height:24px;font-size:12px}
      .field{margin-bottom:8px}
      .history-list{display:flex;flex-direction:column;gap:6px;margin-top:8px}
      .history-item{text-align:left;width:100%;padding:9px 10px;border:1px solid var(--si-border);border-radius:8px;color:var(--vscode-foreground);background:var(--si-surface);cursor:pointer}
      .history-item:hover{border-color:var(--si-accent)}
      .history-date{display:block;font-size:11px;color:var(--si-muted);margin-bottom:3px}
      .history-prompt{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
      </style><title>Superintelligence</title></head><body>
      <header class="topbar">
        <div class="brand"><svg class="brand-mark" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M12 1.6 21.4 5.1v6.7c0 5.2-3.8 9.2-9.4 10.8C6.4 21 2.6 17 2.6 11.8V5.1L12 1.6Zm0 2.3L4.8 6.3v5.5c0 4.1 2.9 7.3 7.2 8.7 4.3-1.4 7.2-4.6 7.2-8.7V6.3L12 3.9Z"/><path fill="currentColor" d="M15.7 8.1c-.7-.7-1.8-1.1-3.2-1.1-2.3 0-3.8 1.2-3.8 3 0 1.5.9 2.3 3.1 2.8l.9.2c1.2.3 1.7.6 1.7 1.3 0 .8-.8 1.3-2 1.3-1.1 0-2-.4-2.7-1.2l-1.5 1.3c1 1.2 2.5 1.9 4.3 1.9 2.5 0 4.1-1.3 4.1-3.3 0-1.6-1-2.5-3.3-3l-.9-.2c-1.1-.3-1.6-.6-1.6-1.2 0-.7.7-1.2 1.8-1.2.9 0 1.7.3 2.3.9l1.3-1.5Z"/></svg><span>Superintelligence</span></div>
        <button class="model-pill" id="activeModelPill" title="Configure model &amp; embeddings">Set model</button>
      </header>
      <nav class="tabs" role="tablist">
        <button class="tab" role="tab" aria-selected="true" data-tab="chat">Chat</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="history">History</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="models">Models</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="mcp">MCP</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="context">Context</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="sandbox">Sandbox</button>
        <button class="tab" role="tab" aria-selected="false" data-tab="memory">Memory</button>
      </nav>
      <section class="pane active" id="chat">
        <div class="session-bar">
          <span class="session-title" id="sessionTitle">New chat</span>
          <button class="action secondary mini" id="newChat">+ New chat</button>
        </div>
        <div class="chatLog" id="chatLog" aria-live="polite"></div>
        <div class="composer">
          <div id="fileSuggestions" class="suggestions" role="listbox"></div>
          <textarea id="prompt" placeholder="Ask the coding agent to build, debug, or edit (@ for files)…"></textarea>
          <div class="composer-foot">
            <div class="composer-opts">
              <span class="note">⌘/Ctrl+Enter · diffs require approval</span>
            </div>
            <div class="composer-actions">
              <button class="action secondary mini" id="configureModel" hidden>Configure model</button>
              <button class="action secondary mini" id="stopTask" hidden>Stop</button>
              <button class="action mini" id="start">Send</button>
            </div>
          </div>
        </div>
      </section>
      <section class="pane" id="history"><div class="row" style="justify-content:space-between"><p style="margin:0">Saved locally for this workspace.</p><button class="action secondary mini" id="clearHistory">Clear history</button></div><div class="history-list" id="historyList"></div></section>
      <section class="pane" id="mcp"><div class="card"><p>Connect HTTP/HTTPS MCP servers. Servers stay disabled until enabled, and every tool call requires approval.</p><div class="field"><label for="mcpName">Server name</label><input id="mcpName" placeholder="For example, docs or issue-tracker"></div><div class="field"><label for="mcpUrl">Streamable HTTP endpoint</label><input id="mcpUrl" placeholder="https://server.example/mcp"></div><button class="action" id="addMcp">Add MCP server</button></div><div class="status" id="mcpStatus" aria-live="polite">No server connections checked yet.</div><div class="history-list" id="mcpList"></div><p class="note" style="margin-top:8px">Stdio servers and automatic command startup are not supported; server tokens use VS Code SecretStorage.</p></section>
      <section class="pane" id="models"><div class="card"><div class="field"><label>Chat provider</label><select data-setting="modelProvider">${providersHtml}</select></div><div class="field"><label>Chat endpoint override</label><input data-setting="modelEndpoint" placeholder="Use provider default"></div><div class="field"><label>Chat model</label><input data-setting="chatModel" placeholder="Model name or ID"></div><div class="row" style="margin-top:8px"><button class="action" id="testServer">Save &amp; test chat</button><button class="action secondary" id="testChat" data-command="superintelligence.testChatProvider">Choose model</button><button class="action secondary" id="fetchLlamaCpp" data-command="superintelligence.fetchModels" hidden>Fetch llama.cpp models</button><button class="action secondary" data-command="superintelligence.setChatApiKey">API key</button></div><p class="note" id="llamaHint" hidden style="margin-top:6px">Fetches model IDs from llama.cpp's OpenAI-compatible <code>/v1/models</code> endpoint.</p></div><div class="card"><div class="field"><label>Embedding provider</label><select data-setting="embeddingProvider">${embeddingsHtml}</select></div><div class="field"><label>Embedding endpoint override</label><input data-setting="embeddingEndpoint" placeholder="Use provider default"></div><div class="field"><label>Embedding model</label><input data-setting="embeddingModel" placeholder="nomic-embed-text"></div><p class="note">Use a dedicated embedding server (for llama.cpp, run a second server with <code>--embeddings</code>).</p><div class="row" style="margin-top:8px"><button class="action" id="saveModelSettings">Save settings</button><button class="action secondary" data-command="superintelligence.fetchEmbeddingModels">Fetch models</button><button class="action secondary" data-command="superintelligence.testEmbeddingProvider">Test</button><button class="action secondary" data-command="superintelligence.setEmbeddingApiKey">API key</button></div></div><div class="status" id="modelStatus" aria-live="polite"></div></section>
      <section class="pane" id="context"><div class="card"><p>Indexing stays local, honors ignore files, and excludes secrets and build outputs.</p><div class="field"><label>Maximum indexed file size (bytes)</label><input type="number" min="1000" max="2000000" data-setting="maxIndexedFileBytes"></div><div class="field"><label>Maximum agent steps per task</label><input type="number" min="1" max="30" data-setting="maxAgentSteps"></div><div class="row" style="margin-top:8px"><button class="action" data-command="superintelligence.index">Index workspace now</button><button class="action secondary" data-command="superintelligence.profile">Workspace profile</button></div></div></section>
      <section class="pane" id="sandbox"><div class="card"><p>Project commands and tests run in a disposable workspace copy in Docker or Podman.</p><div class="field"><label>Container runtime</label><select data-setting="sandboxRuntime"><option value="docker">Docker</option><option value="podman">Podman</option></select></div><div class="field"><label>Sandbox image</label><input data-setting="sandboxImage" placeholder="For example, node:20 or python:3.12"></div><div class="field"><label>Container network</label><select data-setting="sandboxNetwork"><option value="none">None (offline, default)</option><option value="bridge">Bridge (network allowed)</option></select></div><div class="row" style="margin-top:8px"><button class="action" data-command="superintelligence.runCommand">Run command in sandbox…</button></div><p class="note" style="margin-top:8px">Execution is blocked when no sandbox image is configured. Network is off by default.</p></div></section>
      <section class="pane" id="memory"><div class="card"><p>Project memory and task feedback remain local to this workspace.</p><label style="display:flex;align-items:center;gap:6px;font-weight:500"><input type="checkbox" data-setting="selfLearningEnabled" style="width:auto"> Enable feedback-based learning</label><div class="row" style="margin-top:10px"><button class="action" data-command="superintelligence.addMemory">Add project memory</button><button class="action secondary" data-command="superintelligence.memory">Manage memory</button><button class="action secondary" data-command="superintelligence.learning">Learned feedback</button></div></div></section>
      <script nonce="${nonce}">
        const vscode=acquireVsCodeApi();const tabs=[...document.querySelectorAll('.tab')];const panes=[...document.querySelectorAll('.pane')];
        const openTab=id=>{const chosen=tabs.find(t=>t.dataset.tab===id);if(!chosen)return;tabs.forEach(x=>x.setAttribute('aria-selected',String(x===chosen)));panes.forEach(p=>p.classList.toggle('active',p.id===id));if(id==='chat')scrollToBottom();};
        tabs.forEach(t=>t.addEventListener('click',()=>openTab(t.dataset.tab)));
        const modelPill=document.getElementById('activeModelPill');
        modelPill.addEventListener('click',()=>openTab('models'));
        const refreshProviderActions=value=>{const isLlamaCpp=value==='llamaCpp';document.getElementById('fetchLlamaCpp').hidden=!isLlamaCpp;document.getElementById('llamaHint').hidden=!isLlamaCpp;document.getElementById('testChat').hidden=isLlamaCpp;};
        const updateModelPill=values=>{if(!values)return;const p=values.modelProvider||'';const m=values.chatModel||'';modelPill.textContent=p?(m||p):'Set model';};
        document.querySelectorAll('[data-setting]').forEach(el=>{el.addEventListener('change',()=>{let value=el.type==='checkbox'?el.checked:el.type==='number'?Number(el.value):el.value;if(el.dataset.setting==='modelProvider')refreshProviderActions(value);if(el.dataset.setting==='modelProvider'||el.dataset.setting==='chatModel')updateModelPill(modelSettings());vscode.postMessage({type:'settingUpdate',key:el.dataset.setting,value});});});
        document.querySelectorAll('[data-command]').forEach(el=>el.addEventListener('click',()=>vscode.postMessage({type:'command',command:el.dataset.command})));
        function modelSettings(){const keys=['modelProvider','modelEndpoint','chatModel','embeddingProvider','embeddingEndpoint','embeddingModel'];const settings={};for(const key of keys)settings[key]=document.querySelector('[data-setting="'+key+'"]').value;return settings;}
        document.getElementById('saveModelSettings').addEventListener('click',()=>{document.getElementById('modelStatus').textContent='Saving server settings…';vscode.postMessage({type:'saveModelSettings',settings:modelSettings()});});
        document.getElementById('testServer').addEventListener('click',()=>{document.getElementById('modelStatus').textContent='Saving settings and checking the configured server…';vscode.postMessage({type:'saveModelSettings',settings:modelSettings(),testChatConnection:true});});
        const log=document.getElementById('chatLog');const configure=document.getElementById('configureModel');const start=document.getElementById('start');const stopBtn=document.getElementById('stopTask');const promptBox=document.getElementById('prompt');let currentReply;let stepLog=[];let historyItems=[];let currentSession;let taskInFlight=false;let pendingPrompt='';
        const suggestions=document.getElementById('fileSuggestions');let mentionRange=null;let fileSearchTimer;
        function scrollToBottom(){requestAnimationFrame(()=>log.scrollTo({top:log.scrollHeight,behavior:'smooth'}));}
        function appendInline(parent,text){const parts=text.split(/(\`[^\`]+\`|\\*\\*[^*]+\\*\\*)/g);for(const part of parts){if(!part)continue;if(part.startsWith('\`')&&part.endsWith('\`')&&part.length>=2){const c=document.createElement('code');c.textContent=part.slice(1,-1);parent.appendChild(c);}else if(part.startsWith('**')&&part.endsWith('**')&&part.length>=4){const b=document.createElement('strong');b.textContent=part.slice(2,-2);parent.appendChild(b);}else{parent.appendChild(document.createTextNode(part));}}}
        function renderMarkdown(container,text){container.replaceChildren();const lines=String(text||'').replace(/\\r\\n/g,'\\n').split('\\n');let i=0;let listEl=null;const flushList=()=>{listEl=null;};while(i<lines.length){const line=lines[i];if(line.trim().startsWith('\`\`\`')){flushList();const lang=line.trim().slice(3).trim();const codeLines=[];i++;while(i<lines.length&&!lines[i].trim().startsWith('\`\`\`')){codeLines.push(lines[i]);i++;}const pre=document.createElement('pre');const code=document.createElement('code');const joined=codeLines.join('\\n');code.textContent=joined;if(lang)code.dataset.lang=lang;const copy=document.createElement('button');copy.type='button';copy.className='copy-btn';copy.textContent='Copy';copy.addEventListener('click',()=>{navigator.clipboard?.writeText(joined);copy.textContent='Copied';setTimeout(()=>{copy.textContent='Copy';},1200);});pre.append(copy,code);container.appendChild(pre);i++;continue;}if(/^---+$/.test(line.trim())){flushList();container.appendChild(document.createElement('hr'));i++;continue;}const heading=line.match(/^(#{1,3})\\s+(.+)$/);if(heading){flushList();const h=document.createElement('h'+heading[1].length);appendInline(h,heading[2]);container.appendChild(h);i++;continue;}const bullet=line.match(/^\\s*[-*]\\s+(.+)$/);if(bullet){if(!listEl){listEl=document.createElement('ul');container.appendChild(listEl);}const li=document.createElement('li');appendInline(li,bullet[1]);listEl.appendChild(li);i++;continue;}if(!line.trim()){flushList();i++;continue;}flushList();const p=document.createElement('p');appendInline(p,line);container.appendChild(p);i++;}}
        function showEmptyHero(){log.replaceChildren();const hero=document.createElement('div');hero.className='empty-hero';const h3=document.createElement('h3');h3.textContent='Ready to code';const sub=document.createElement('p');sub.textContent='Ask the agent to inspect files, build features, fix bugs, or run sandboxed tests.';const grid=document.createElement('div');grid.className='starter-grid';['Create a responsive landing page','Inspect workspace architecture','Review code for bugs','Add unit tests'].forEach(label=>{const btn=document.createElement('button');btn.type='button';btn.className='chip';btn.textContent=label;btn.addEventListener('click',()=>{promptBox.value=label;promptBox.focus();});grid.appendChild(btn);});hero.append(h3,sub,grid);log.appendChild(hero);}
        function appendStepLine(stepsList,raw){if(!stepsList||!raw)return;const li=document.createElement('li');li.className='step-row';const m=String(raw).match(/^\\[([A-Za-z]+)\\]\\s*(.*)$/);if(m){const pill=document.createElement('span');const phase=m[1].toLowerCase();pill.className='phase-pill '+phase;pill.textContent=m[1];const txt=document.createElement('span');txt.textContent=m[2];li.append(pill,txt);}else{li.textContent=raw;}stepsList.appendChild(li);}
        function renderSessionMessages(session){log.replaceChildren();const msgs=session&&Array.isArray(session.messages)?session.messages:[];if(!msgs.length){showEmptyHero();return;}msgs.forEach((item,idx)=>{appendTurn('You',item.prompt,false,idx);appendTurn('Superintelligence',item.response,false,idx,item);});}
        function startEditTurn(turnIndex,originalText,bubble,body){if(taskInFlight)return;const ta=document.createElement('textarea');ta.className='msg-edit-box';ta.value=originalText;const row=document.createElement('div');row.className='row';const saveBtn=document.createElement('button');saveBtn.type='button';saveBtn.className='action mini';saveBtn.textContent='Save & Send';const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.className='action secondary mini';cancelBtn.textContent='Cancel';row.append(saveBtn,cancelBtn);body.replaceChildren(ta,row);ta.focus();cancelBtn.addEventListener('click',()=>{body.textContent=originalText;});saveBtn.addEventListener('click',()=>{const nextPrompt=ta.value.trim();if(!nextPrompt||taskInFlight)return;const turns=[...log.querySelectorAll('.bubble')];const startAt=turns.indexOf(bubble);if(startAt>=0)for(let i=startAt;i<turns.length;i++)turns[i].remove();if(currentSession&&Array.isArray(currentSession.messages))currentSession.messages=currentSession.messages.slice(0,turnIndex);configure.hidden=true;appendTurn('You',nextPrompt,false,turnIndex);stepLog=[];currentReply=appendTurn('Superintelligence','',true,turnIndex);taskInFlight=true;start.disabled=true;stopBtn.hidden=false;stopBtn.disabled=false;vscode.postMessage({type:'startTask',prompt:nextPrompt,sessionId:currentSession?currentSession.id:'',editFromIndex:turnIndex});});}
        function appendTurn(role,text,live=false,turnIndex=-1,savedItem=null){const hero=log.querySelector('.empty-hero');if(hero)hero.remove();const bubble=document.createElement('div');bubble.className='bubble '+(role==='You'?'user':'assistant');const head=document.createElement('div');head.className='bubble-head';const who=document.createElement('span');who.textContent=role==='You'?'You':'Superintelligence Agent';head.appendChild(who);if(role==='You'&&turnIndex>=0){const editBtn=document.createElement('button');editBtn.type='button';editBtn.className='icon-btn';editBtn.textContent='Edit';head.appendChild(editBtn);bubble.appendChild(head);const body=document.createElement('div');body.className='md-body';body.textContent=text;editBtn.addEventListener('click',()=>startEditTurn(turnIndex,text,bubble,body));bubble.appendChild(body);log.appendChild(bubble);scrollToBottom();return{bubble,body};}bubble.appendChild(head);if(role==='You'){const body=document.createElement('div');body.className='md-body';body.textContent=text;bubble.appendChild(body);log.appendChild(bubble);scrollToBottom();return{bubble,body};}let planBox=null;let stepsBox=null;let stepsList=null;let summarySpan=null;let dot=null;const savedSteps=savedItem&&Array.isArray(savedItem.steps)?savedItem.steps:[];const savedPlan=savedItem&&Array.isArray(savedItem.plan)?savedItem.plan:[];const savedEdits=savedItem&&Array.isArray(savedItem.edits)?savedItem.edits:[];planBox=document.createElement('div');planBox.className='plan-box';planBox.hidden=true;bubble.appendChild(planBox);if(savedPlan.length)renderPlan(planBox,savedPlan);if(live||savedSteps.length){stepsBox=document.createElement('details');stepsBox.className='steps-box';stepsBox.open=live;const summary=document.createElement('summary');if(live){dot=document.createElement('span');dot.className='pulse';summary.appendChild(dot);}summarySpan=document.createElement('span');summarySpan.textContent=live?'Working…':'Steps ('+savedSteps.length+')';summary.appendChild(summarySpan);stepsList=document.createElement('ul');stepsList.className='steps-list';savedSteps.forEach(s=>appendStepLine(stepsList,s));stepsBox.append(summary,stepsList);bubble.appendChild(stepsBox);}const body=document.createElement('div');body.className='md-body';if(text)renderMarkdown(body,text);const editsBox=document.createElement('div');editsBox.className='edits-box';editsBox.hidden=true;if(savedEdits.length)renderEditsBox(editsBox,savedEdits);bubble.append(body,editsBox);log.appendChild(bubble);scrollToBottom();return{bubble,body,planBox,stepsBox,stepsList,summarySpan,dot,editsBox};}
        function renderPlan(box,steps){if(!box||!Array.isArray(steps)||!steps.length)return;box.hidden=false;box.replaceChildren();const title=document.createElement('div');title.className='plan-title';title.textContent='Task Plan';box.appendChild(title);const icons={pending:'○',in_progress:'◐',done:'✓',failed:'✕'};steps.forEach(step=>{const row=document.createElement('div');row.className='plan-item '+(step.status||'pending');const icon=document.createElement('span');icon.className='plan-icon';icon.textContent=icons[step.status]||'○';const label=document.createElement('span');label.textContent=step.title;row.append(icon,label);box.appendChild(row);});}
        function renderEditsBox(box,items){if(!box||!Array.isArray(items)||!items.length)return;box.hidden=false;box.replaceChildren();const title=document.createElement('div');title.className='plan-title';title.textContent='Workspace Files ('+items.length+')';box.appendChild(title);items.forEach(item=>{const row=document.createElement('div');row.className='edit-row';const btn=document.createElement('button');btn.type='button';btn.className='edit-link';btn.textContent=item.path;btn.title='Open '+item.path;btn.addEventListener('click',()=>vscode.postMessage({type:'openFile',path:item.path}));const badge=document.createElement('span');badge.className='badge';badge.textContent=(item.operation||'update')+(item.applied?' · saved':' · skipped');row.append(btn,badge);box.appendChild(row);});}
        function renderHistory(items){historyItems=Array.isArray(items)?items:[];const list=document.getElementById('historyList');list.replaceChildren();if(!historyItems.length){const empty=document.createElement('p');empty.textContent='No saved chat sessions for this workspace yet.';list.appendChild(empty);return;}historyItems.slice().reverse().forEach(session=>{const button=document.createElement('button');button.className='history-item';const date=document.createElement('span');date.className='history-date';date.textContent=new Date(session.updatedAt).toLocaleString();const title=document.createElement('span');title.className='history-prompt';title.textContent=session.title||'New chat';button.append(date,title);button.addEventListener('click',()=>{currentSession=session;document.getElementById('sessionTitle').textContent=session.title||'New chat';openTab('chat');renderSessionMessages(session);promptBox.value='';scrollToBottom();});list.appendChild(button);});}
        document.getElementById('newChat').addEventListener('click',()=>vscode.postMessage({type:'newSession'}));
        function renderMcpServers(items){const list=document.getElementById('mcpList');list.replaceChildren();if(!Array.isArray(items)||!items.length){const empty=document.createElement('p');empty.textContent='No MCP servers configured for this workspace.';list.appendChild(empty);return;}items.forEach(server=>{const card=document.createElement('div');card.className='card';const title=document.createElement('strong');title.textContent=server.name;const endpoint=document.createElement('div');endpoint.className='history-date';endpoint.textContent=server.url;const state=document.createElement('div');state.className='note';state.style.marginBottom='6px';state.textContent=server.enabled?'Enabled for approved chat tool calls':'Disabled';const controls=document.createElement('div');controls.className='row';const button=(label,type)=>{const b=document.createElement('button');b.className='action secondary mini';b.textContent=label;b.addEventListener('click',()=>vscode.postMessage({type,serverId:server.id,enabled:!server.enabled}));controls.appendChild(b);};button(server.enabled?'Disable':'Enable','mcpToggle');button('Test / list tools','mcpTest');button('Set token','mcpToken');button('Remove','mcpRemove');card.replaceChildren(title,endpoint,state,controls);list.appendChild(card);});}
        configure.addEventListener('click',()=>openTab('models'));
        stopBtn.addEventListener('click',()=>{stopBtn.disabled=true;vscode.postMessage({type:'cancelTask'});});
        const expandSlash=(prompt)=>{const m=prompt.match(/^\\/(plan|review|fix|test|memory)(?:\\s+([\\s\\S]*))?$/i);if(!m)return prompt;const rest=(m[2]||'').trim();if(m[1].toLowerCase()==='plan')return 'Propose a step-by-step plan before editing. Do not change files yet.'+(rest?' '+rest:'');if(m[1].toLowerCase()==='review')return 'Review the workspace code for bugs and security issues. Do not change files unless asked.'+(rest?' '+rest:'');if(m[1].toLowerCase()==='fix')return 'Diagnose and fix bugs in the workspace.'+(rest?' '+rest:'');if(m[1].toLowerCase()==='memory')return 'Summarize the approved project memory and learned feedback for this workspace in plain language. Do not change files unless asked to add, update, or delete memory.'+(rest?' '+rest:'');return 'Write and run sandboxed tests.'+(rest?' '+rest:'');};
        start.addEventListener('click',()=>{const prompt=expandSlash(promptBox.value.trim());if(!prompt){promptBox.focus();return;}if(taskInFlight)return;if(!currentSession){start.disabled=true;pendingPrompt=prompt;vscode.postMessage({type:'newSession'});return;}configure.hidden=true;const nextIdx=Array.isArray(currentSession.messages)?currentSession.messages.length:0;appendTurn('You',prompt,false,nextIdx);promptBox.value='';stepLog=[];currentReply=appendTurn('Superintelligence','',true,nextIdx);taskInFlight=true;start.disabled=true;stopBtn.hidden=false;stopBtn.disabled=false;vscode.postMessage({type:'startTask',prompt,sessionId:currentSession.id});});
        promptBox.addEventListener('keydown',event=>{if(event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();start.click();}});
        const slashCommands=[
          {cmd:'/plan ',desc:'Propose a step-by-step plan before editing'},
          {cmd:'/review ',desc:'Security & correctness review of workspace code'},
          {cmd:'/fix ',desc:'Diagnose and fix bugs in the workspace'},
          {cmd:'/test ',desc:'Write and run sandboxed tests'},
          {cmd:'/memory',desc:'Review saved project memory'},
          {cmd:'/clear',desc:'Start a fresh chat session'}
        ];
        promptBox.addEventListener('input',()=>{const val=promptBox.value;if(val.startsWith('/')&&!/\\s/.test(val)){const q=val.toLowerCase();const hits=slashCommands.filter(s=>s.cmd.startsWith(q));suggestions.replaceChildren();hits.forEach(s=>{const b=document.createElement('button');b.type='button';b.dataset.slash=s.cmd;b.textContent=s.cmd.trim()+' — '+s.desc;suggestions.appendChild(b);});mentionRange=null;suggestions.classList.toggle('open',hits.length>0);return;}const before=val.slice(0,promptBox.selectionStart);const match=before.match(/(?:^|\\s)@([^\\s@]*)$/);if(!match){mentionRange=null;suggestions.classList.remove('open');return;}const query=match[1];mentionRange={start:before.length-query.length-1,end:promptBox.selectionStart};clearTimeout(fileSearchTimer);fileSearchTimer=setTimeout(()=>vscode.postMessage({type:'fileSearch',query}),120);});
        suggestions.addEventListener('mousedown',event=>{const slashBtn=event.target.closest('button[data-slash]');if(slashBtn){event.preventDefault();const cmd=slashBtn.dataset.slash;suggestions.classList.remove('open');if(cmd==='/clear'){promptBox.value='';vscode.postMessage({type:'newSession'});return;}promptBox.value=cmd;promptBox.focus();return;}const button=event.target.closest('button[data-path]');if(!button||!mentionRange)return;event.preventDefault();const path=button.dataset.path;const replacement='@"'+path+'" ';promptBox.setRangeText(replacement,mentionRange.start,mentionRange.end,'end');promptBox.focus();mentionRange=null;suggestions.classList.remove('open');});
        document.getElementById('clearHistory').addEventListener('click',()=>vscode.postMessage({type:'clearHistory'}));
        document.getElementById('addMcp').addEventListener('click',()=>{const name=document.getElementById('mcpName').value.trim();const url=document.getElementById('mcpUrl').value.trim();if(!name||!url){document.getElementById('mcpStatus').textContent='Enter a server name and endpoint.';return;}document.getElementById('mcpStatus').textContent='Adding MCP server…';vscode.postMessage({type:'mcpAdd',name,url});});
        showEmptyHero();
        window.addEventListener('message',event=>{const m=event.data;if(m.type==='settings'){for(const [k,v]of Object.entries(m.values)){const el=document.querySelector('[data-setting="'+k+'"][data-setting]');if(el){if(el.type==='checkbox')el.checked=!!v;else el.value=v??'';}}refreshProviderActions(m.values.modelProvider);updateModelPill(m.values);}else if(m.type==='modelStatus'){document.getElementById('modelStatus').textContent=m.text;}else if(m.type==='fileSuggestions'){if(mentionRange){suggestions.replaceChildren();(m.items||[]).forEach(path=>{const button=document.createElement('button');button.type='button';button.dataset.path=path;button.textContent=path;suggestions.appendChild(button);});suggestions.classList.toggle('open',suggestions.childElementCount>0);}}else if(m.type==='sessions'){renderHistory(m.items);if(!historyItems.length){currentSession=undefined;document.getElementById('sessionTitle').textContent='New chat';showEmptyHero();}else if(currentSession){const matched=historyItems.find(item=>item.id===currentSession.id);if(matched){currentSession=matched;document.getElementById('sessionTitle').textContent=matched.title||'New chat';}}else{currentSession=historyItems[historyItems.length-1];document.getElementById('sessionTitle').textContent=currentSession.title||'New chat';renderSessionMessages(currentSession);}}else if(m.type==='sessionCreated'){currentSession=m.session;configure.hidden=true;start.disabled=taskInFlight;document.getElementById('sessionTitle').textContent=currentSession.title||'New chat';showEmptyHero();promptBox.value='';openTab('chat');if(pendingPrompt){promptBox.value=pendingPrompt;pendingPrompt='';start.click();}}else if(m.type==='mcpServers'){renderMcpServers(m.items);document.getElementById('mcpName').value='';document.getElementById('mcpUrl').value='';}else if(m.type==='mcpStatus'){document.getElementById('mcpStatus').textContent=m.text;}else if(m.type==='taskStatus'){if(currentReply&&m.text){if(stepLog[stepLog.length-1]!==m.text){stepLog.push(m.text);appendStepLine(currentReply.stepsList,m.text);}if(currentReply.summarySpan)currentReply.summarySpan.textContent=m.text.replace(/^\\[[A-Za-z]+\\]\\s*/,'');}scrollToBottom();}else if(m.type==='taskPlan'){if(currentReply)renderPlan(currentReply.planBox,m.steps);scrollToBottom();}else if(m.type==='taskEdits'){if(currentReply)renderEditsBox(currentReply.editsBox,m.items);scrollToBottom();}else if(m.type==='taskResult'){if(!currentReply){pendingPrompt='';currentReply=appendTurn('Superintelligence',m.text,false);}else{renderMarkdown(currentReply.body,m.text);}configure.hidden=!m.text.startsWith('Setup required:');scrollToBottom();}else if(m.type==='taskFinished'){taskInFlight=false;start.disabled=false;stopBtn.hidden=true;stopBtn.disabled=false;if(currentReply){if(currentReply.dot)currentReply.dot.remove();if(currentReply.stepsBox){if(!stepLog.length){currentReply.stepsBox.remove();}else{currentReply.summarySpan.textContent='Completed '+stepLog.length+' step'+(stepLog.length===1?'':'s');currentReply.stepsBox.open=false;}}}currentReply=undefined;stepLog=[];}else if(m.type==='settingSaved'){const el=document.querySelector('[data-setting="'+m.key+'"][data-setting]');if(el){el.title='Saved to workspace settings';}}});
        vscode.postMessage({type:'ready'});
      </script></body></html>`;
  }
}
