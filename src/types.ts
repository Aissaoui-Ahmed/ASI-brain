export interface Chunk {
  path: string;
  text: string;
  vector: number[];
}

export interface MemoryItem {
  id: string;
  text: string;
  createdAt: string;
  vector?: number[];
  embeddingModel?: string;
}

export interface LearningExample {
  id: string;
  task: string;
  assistantSummary: string;
  changedPaths: string[];
  userNote: string;
  rating: 'helpful' | 'needs-work';
  editsApplied: boolean;
  testsPassed?: boolean;
  createdAt: string;
  vector?: number[];
  embeddingModel?: string;
}

export interface TaskHistoryItem {
  id: string;
  prompt: string;
  response: string;
  steps?: string[];
  plan?: AgentPlanStep[];
  edits?: Array<{ path: string; operation: string; lines: number; applied: boolean }>;
  rating?: 'helpful' | 'needs-work';
  createdAt: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: TaskHistoryItem[];
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
}

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolCall {
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

export interface McpToolResult {
  serverId: string;
  serverName: string;
  toolName: string;
  content: string;
  isError: boolean;
}

export interface WorkspaceData {
  chunks: Chunk[];
  memory: MemoryItem[];
  learning: LearningExample[];
  history: TaskHistoryItem[];
  sessions: ChatSession[];
  mcpServers: McpServerConfig[];
  indexedAt?: string;
  embeddingModel?: string;
}

export interface EditProposal {
  path: string;
  content: string;
  operation?: 'create' | 'replace' | 'delete';
}

export interface AgentPlanStep {
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
}

export interface AgentToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export interface AgentStepRecord {
  tool: string;
  arguments: Record<string, unknown>;
  output: string;
  isError: boolean;
}

export interface TaskResult {
  response: string;
  edits: EditProposal[];
  mcpCalls: McpToolCall[];
  toolCalls: AgentToolCall[];
  reasoning?: string;
}

export interface Profile {
  os: string;
  editor: string;
  languages: string[];
  tools: string[];
  manifests: string[];
  dependencyHints: string[];
}
