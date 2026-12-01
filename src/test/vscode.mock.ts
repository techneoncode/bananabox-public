export class EventEmitter<T> {
  private listeners = new Set<(event: T) => void>();
  event = (fn: (event: T) => void) => { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; };
  fire(value: T) { for (const fn of this.listeners) fn(value); }
  dispose() { this.listeners.clear(); }
}
export const workspace = {
  workspaceFolders: [],
  getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
  onDidChangeConfiguration: (_fn: (e: unknown) => void) => ({ dispose() {} }),
  openTextDocument: async (..._args: any[]): Promise<any> => ({}),
};
export const extensions = {
  getExtension: (_id: string): unknown => undefined,
  onDidChange: (_fn: () => void) => ({ dispose() {} }),
};
/** Language model API: tests replace `selectChatModels`; nothing here talks to a real model. */
export const lm = {
  selectChatModels: async (..._args: any[]): Promise<any[]> => [],
  onDidChangeChatModels: (_fn: () => void) => ({ dispose() {} }),
};
export class LanguageModelChatMessage {
  static User(content: string) { return { role: 1, content }; }
}
export class LanguageModelError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
  static NoPermissions(message = '') { return new LanguageModelError(message, 'NoPermissions'); }
  static Blocked(message = '') { return new LanguageModelError(message, 'Blocked'); }
  static NotFound(message = '') { return new LanguageModelError(message, 'NotFound'); }
}
export class CancellationTokenSource {
  token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  cancel() { this.token.isCancellationRequested = true; }
  dispose() {}
}
export const commands = { executeCommand: async () => undefined };
export const env = { language: 'en' };
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
export const ProgressLocation = { Notification: 15 };
export const window = {
  createOutputChannel: () => ({ appendLine() {}, dispose() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {} }),
  showQuickPick: async (..._args: any[]): Promise<any> => undefined,
  showWarningMessage: async (..._args: any[]): Promise<any> => undefined,
  showTextDocument: async (..._args: any[]): Promise<any> => undefined,
};
export const Uri = {
  file: (path: string) => ({ scheme: 'file', fsPath: path, toString: () => `file://${path}` }),
  parse: (url: string) => ({ scheme: new URL(url).protocol.slice(0, -1), fsPath: new URL(url).pathname, toString: () => url }),
};

export const authentication = { getSession: async (..._args: any[]): Promise<any> => undefined };
export class TreeItem { constructor(public label: string, public collapsibleState?: number) {} }
export class ThemeIcon { constructor(public id: string) {} }
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
export const FileSystemError = { FileNotFound: () => new Error('File not found') };

export const FileType = { File: 1, Directory: 2, SymbolicLink: 64 };

export const ViewColumn = { Active: -1, One: 1 };

export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };
