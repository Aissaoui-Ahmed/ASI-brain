class Uri {
  constructor(fsPath) { this.fsPath = fsPath; this.scheme = 'file'; }
  toString() { return this.fsPath; }
  static joinPath(base, ...parts) {
    const path = require('node:path');
    return new Uri(path.join(base.fsPath, ...parts));
  }
  static from(value) { return new Uri(value.path || ''); }
}

module.exports = {
  Uri,
  workspace: {
    fs: {},
    getConfiguration() { return { get(_key, fallback) { return fallback; } }; },
    onDidChangeConfiguration() { return { dispose() {} }; },
    getWorkspaceFolder() { return undefined; },
    findFiles: async () => [],
    asRelativePath(uri) { return uri.fsPath || String(uri); }
  },
  window: {},
  commands: {},
  env: { appName: 'test', version: '1.85.0' },
  FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
  EventEmitter: class { constructor() { this.event = () => {}; } fire() {} dispose() {} },
  ProgressLocation: { Notification: 15 },
  ConfigurationTarget: { Workspace: 2 },
  Position: class { constructor(line, character) { this.line = line; this.character = character; } },
  Range: class { constructor(start, end) { this.start = start; this.end = end; } },
  WorkspaceEdit: class {},
  TabInputText: class {},
  TabInputTextDiff: class {}
};
