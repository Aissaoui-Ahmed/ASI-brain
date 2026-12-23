const fileAction = /\b(create|make|generate|write|build|develop|scaffold|add|append|insert|edit|modify|update|change|replace|remove|delete|rename|fix|implement|refactor)\b/i;
const fileTarget = /@(?:"[^"]+"|[^\s@]+)|\b[\w./-]+\.[A-Za-z][A-Za-z0-9]{0,9}\b|\b(files?|docs?|documentation|readme|tests?|test\s+files?|source\s+code|modules?|scripts?|components?|pages?|landing\s+pages?|websites?|web\s*apps?|apps?|dashboards?|forms?|apis?|endpoints?|servers?|programs?|projects?|folders?|directories|configuration)\b/i;
const negatedEdit = /\b(don't|do not|without|never)\s+(?:create|make|generate|write|build|add|edit|modify|update|change|replace|remove|delete)\b/i;
const readOnlyQuestion = /^\s*(?:what|why|how|where|when|which|who|does|do|did|is|are|was|were|explain|describe|summarize|review|audit|check|inspect|find|list|show|tell\s+me)\b/i;
const politeEditRequest = /\b(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+)(?:create|make|generate|write|build|develop|scaffold|add|append|insert|edit|modify|update|change|replace|remove|delete|rename|fix|implement|refactor)\b/i;

/** Recognizes plain-language workspace change requests, including requests without an @file mention. */
export function requestsFileChanges(prompt: string): boolean {
  if (negatedEdit.test(prompt)) return false;
  if (readOnlyQuestion.test(prompt) && !politeEditRequest.test(prompt)) return false;
  return fileAction.test(prompt) && fileTarget.test(prompt);
}

export function expandSlashCommand(prompt: string): string {
  const trimmed = prompt.trim();
  const match = trimmed.match(/^\/(plan|review|fix|test|memory)(?:\s+([\s\S]*))?$/i);
  if (!match) return prompt;
  const command = match[1]!.toLowerCase();
  const rest = (match[2] ?? '').trim();
  if (command === 'plan') return `Propose a step-by-step plan before editing. Do not change files yet.${rest ? ` ${rest}` : ''}`;
  if (command === 'review') return `Review the workspace code for bugs and security issues. Do not change files unless asked.${rest ? ` ${rest}` : ''}`;
  if (command === 'fix') return `Diagnose and fix bugs in the workspace.${rest ? ` ${rest}` : ''}`;
  if (command === 'memory') return `Summarize the approved project memory and learned feedback for this workspace in plain language. Do not change files unless asked to add, update, or delete memory.${rest ? ` ${rest}` : ''}`;
  return `Write and run sandboxed tests.${rest ? ` ${rest}` : ''}`;
}
