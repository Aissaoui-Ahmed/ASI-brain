import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { containsSecretText, isWithin } from './workspaceSafety';

const MAX_RULE_FILE_BYTES = 24_000;
const MAX_RULES_CHARS = 12_000;
const RULE_FILES = ['AGENTS.md', 'GEMINI.md', '.agents/AGENTS.md', '.agents/GEMINI.md', '.superintelligence/AGENTS.md'];

async function readRuleFile(workspaceRoot: string, relative: string): Promise<string | undefined> {
  const candidate = path.join(workspaceRoot, relative);
  try {
    const stat = await fs.lstat(candidate);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_RULE_FILE_BYTES) return undefined;
    const realRoot = await fs.realpath(workspaceRoot);
    const realFile = await fs.realpath(candidate);
    if (!isWithin(realRoot, realFile)) return undefined;
    const text = (await fs.readFile(realFile, 'utf8')).trim();
    if (!text || containsSecretText(text)) return undefined;
    return text.slice(0, MAX_RULE_FILE_BYTES);
  } catch {
    return undefined;
  }
}

async function listRuleDirectory(workspaceRoot: string): Promise<string[]> {
  const directory = path.join(workspaceRoot, '.superintelligence', 'rules');
  try {
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return [];
    const realRoot = await fs.realpath(workspaceRoot);
    const realDir = await fs.realpath(directory);
    if (!isWithin(realRoot, realDir)) return [];
    const entries = await fs.readdir(realDir, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith('.md'))
      .map(entry => path.join('.superintelligence', 'rules', entry.name))
      .sort();
  } catch {
    return [];
  }
}

/** Loads always-on workspace guidance from AGENTS.md, GEMINI.md, and local rule files. */
export async function loadWorkspaceRules(workspaceRoot: string): Promise<string> {
  const sections: string[] = [];
  let remaining = MAX_RULES_CHARS;
  const relatives = [...RULE_FILES, ...await listRuleDirectory(workspaceRoot)];
  for (const relative of relatives) {
    if (remaining <= 0) break;
    const text = await readRuleFile(workspaceRoot, relative);
    if (!text) continue;
    const section = `### ${relative.replace(/\\/g, '/')}\n${text}`.slice(0, remaining);
    sections.push(section);
    remaining -= section.length;
  }
  return sections.join('\n\n');
}
