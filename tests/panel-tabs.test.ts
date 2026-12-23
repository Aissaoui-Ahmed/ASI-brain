import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as vm from 'node:vm';
import { SuperintelligencePanel, type PanelActions } from '../src/panel';

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  contains(name: string): boolean { return this.tokens().includes(name); }
  add(name: string): void { if (!this.contains(name)) this.el.className = [...this.tokens(), name].join(' '); }
  remove(name: string): void { this.el.className = this.tokens().filter(token => token !== name).join(' '); }
  toggle(name: string, force?: boolean): boolean {
    const on = force ?? !this.contains(name);
    if (on) this.add(name); else this.remove(name);
    return on;
  }
}

class FakeElement {
  tagName: string;
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(event: { target: FakeElement; preventDefault(): void }) => void>> = {};
  className = '';
  id = '';
  hidden = false;
  disabled = false;
  value = '';
  checked = false;
  type = '';
  title = '';
  selectionStart = 0;
  textContent = '';
  style: Record<string, string> = {};
  dataset: Record<string, string>;
  classList = new FakeClassList(this);

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_target, key) => this.attrs['data-' + String(key).replace(/[A-Z]/g, ch => '-' + ch.toLowerCase())],
      set: (_target, key, value) => {
        this.attrs['data-' + String(key).replace(/[A-Z]/g, ch => '-' + ch.toLowerCase())] = String(value);
        return true;
      }
    });
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
    if (name === 'id') this.id = value;
    if (name === 'class') this.className = value;
    if (name === 'type') this.type = value;
    if (name === 'hidden') this.hidden = true;
  }
  getAttribute(name: string): string | null { return this.attrs[name] ?? null; }
  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) this.appendChild(typeof node === 'string' ? textNode(node) : node);
  }
  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.children = [];
    this.textContent = '';
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  addEventListener(type: string, handler: (event: { target: FakeElement; preventDefault(): void }) => void): void {
    (this.listeners[type] ??= []).push(handler);
  }
  click(): void {
    for (const handler of this.listeners.click ?? []) handler({ target: this, preventDefault() {} });
  }
  focus(): void {}
  scrollTo(): void {}
  setRangeText(): void {}
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (matches(node, selector)) return node;
      node = node.parent;
    }
    return null;
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (matches(child, selector)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  get childElementCount(): number { return this.children.filter(child => child.tagName !== '#TEXT').length; }
}

function textNode(text: string): FakeElement {
  const node = new FakeElement('#text');
  node.textContent = text;
  return node;
}

function matches(el: FakeElement, selector: string): boolean {
  if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  const attr = selector.match(/^\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\](?:\[([^=\]]+)\])?$/);
  if (attr) {
    const hasFirst = attr[2] === undefined ? el.attrs[attr[1]!] !== undefined || Boolean((el as unknown as Record<string, unknown>)[attr[1]!]) : el.getAttribute(attr[1]!) === attr[2] || String((el as unknown as Record<string, unknown>)[attr[1]!] ?? '') === attr[2];
    if (!hasFirst) return false;
    if (attr[3]) return el.attrs[attr[3]] !== undefined;
    return true;
  }
  if (selector.includes('[')) {
    const tag = selector.slice(0, selector.indexOf('['));
    const rest = selector.slice(selector.indexOf('['));
    return (!tag || el.tagName === tag.toUpperCase()) && matches(el, rest);
  }
  return el.tagName === selector.toUpperCase();
}

function parseHtml(html: string): FakeElement {
  const root = new FakeElement('html');
  const stack = [root];
  const tokens = html.match(/<!--[\s\S]*?-->|<\/?[^>]+>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith('<!--')) continue;
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (token.startsWith('<')) {
      const tag = token.match(/^<\/?([A-Za-z0-9]+)/)?.[1] ?? 'div';
      const el = new FakeElement(tag);
      for (const attr of token.matchAll(/([:@A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        if (attr[1] === tag) continue;
        el.setAttribute(attr[1]!, attr[2] ?? attr[3] ?? attr[4] ?? '');
      }
      stack[stack.length - 1]!.appendChild(el);
      if (!token.endsWith('/>') && !['meta', 'input', 'br', 'img', 'hr'].includes(tag.toLowerCase())) stack.push(el);
      continue;
    }
    const text = token.replace(/\s+/g, ' ').trim();
    if (text) stack[stack.length - 1]!.appendChild(textNode(text));
  }
  return root;
}

function stubActions(): PanelActions {
  return {
    startTask: async () => undefined,
    cancelTask() {},
    openFile: async () => undefined,
    command: async () => undefined,
    sessions: async () => [],
    createSession: async () => ({ id: 's1', title: 'New chat', createdAt: '', updatedAt: '', messages: [] }),
    files: async () => [],
    clearHistory: async () => undefined,
    mcpServers: async () => [],
    addMcpServer: async () => undefined,
    removeMcpServer: async () => true,
    toggleMcpServer: async () => undefined,
    setMcpToken: async () => true,
    testMcpServer: async () => []
  };
}

function renderPanelHtml(): string {
  const panel = new SuperintelligencePanel(stubActions());
  const view = {
    webview: {
      options: {},
      html: '',
      cspSource: 'vscode-resource:',
      onDidReceiveMessage() { return { dispose() {} }; },
      postMessage: async () => true
    },
    onDidDispose() { return { dispose() {} }; }
  };
  panel.resolveWebviewView(view as never);
  return view.webview.html;
}

function extractScript(html: string): string {
  const match = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
  assert.ok(match, 'panel HTML should include the nonce script');
  return match[1]!;
}

describe('panel tabs', () => {
  it('emits a parseable webview script with intact slash-command escapes', () => {
    const script = extractScript(renderPanelHtml());
    assert.match(script, /prompt\.match\(\/\^\\\/\(plan\|review\|fix\|test\|memory\)\(\?:\\s\+\(\[\\s\\S\]\*\)\)\?\$\/i\)/);
    assert.doesNotThrow(() => new vm.Script(script));
  });

  it('switches History and Models panes when those tabs are clicked', () => {
    const html = renderPanelHtml();
    const documentRoot = parseHtml(html.replace(/<script[\s\S]*?<\/script>/, ''));
    const document = {
      querySelectorAll: (selector: string) => documentRoot.querySelectorAll(selector),
      querySelector: (selector: string) => documentRoot.querySelector(selector),
      getElementById: (id: string) => documentRoot.querySelector('#' + id),
      createElement: (tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => textNode(text)
    };
    const posted: unknown[] = [];
    const sandbox = {
      document,
      window: { addEventListener() {} },
      acquireVsCodeApi: () => ({ postMessage(message: unknown) { posted.push(message); } }),
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      navigator: { clipboard: { writeText: async () => undefined } },
      setTimeout,
      clearTimeout
    };
    vm.runInNewContext(extractScript(html), sandbox);
    const historyTab = document.querySelectorAll('.tab').find(tab => tab.dataset.tab === 'history');
    const modelsTab = document.querySelectorAll('.tab').find(tab => tab.dataset.tab === 'models');
    assert.ok(historyTab && modelsTab);
    historyTab.click();
    assert.equal(document.getElementById('history')?.classList.contains('active'), true);
    assert.equal(document.getElementById('chat')?.classList.contains('active'), false);
    assert.equal(historyTab.getAttribute('aria-selected'), 'true');
    modelsTab.click();
    assert.equal(document.getElementById('models')?.classList.contains('active'), true);
    assert.equal(document.getElementById('history')?.classList.contains('active'), false);
    assert.equal(modelsTab.getAttribute('aria-selected'), 'true');
    assert.equal((posted[0] as { type?: string } | undefined)?.type, 'ready');
  });
});
