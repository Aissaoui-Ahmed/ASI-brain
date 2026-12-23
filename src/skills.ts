import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface SkillReference {
  name: string;
  filePath: string;
}

export interface Skill {
  name: string;
  description: string;
  triggers: string[];
  instructions: string;
  source: 'built-in' | 'workspace';
  score: number;
  references: SkillReference[];
}

const MAX_SKILL_FILES = 80;
const MAX_SKILL_BYTES = 24_000;
const MAX_SKILLS_PER_TASK = 3;
const MAX_INSTRUCTIONS_PER_TASK = 8_000;
const ALWAYS_ON_SKILLS = ['cognitive-architecture'];
const stopWords = new Set(['a', 'add', 'an', 'and', 'are', 'as', 'at', 'be', 'change', 'code', 'create', 'delete', 'edit', 'file', 'files', 'for', 'from', 'generate', 'how', 'i', 'implement', 'in', 'into', 'is', 'it', 'make', 'me', 'modify', 'my', 'of', 'on', 'or', 'our', 'please', 'project', 'refactor', 'remove', 'replace', 'the', 'this', 'to', 'update', 'we', 'with', 'write', 'you']);

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) return trimmed.slice(1, -1).trim();
  return trimmed;
}

function parseFrontMatter(block: string): Map<string, string> {
  const fields = new Map<string, string>();
  const lines = block.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]!.match(/^([a-zA-Z][\w-]*):\s*(.*?)\s*$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    let value = match[2]!;
    if (value === '>' || value === '>-' || value === '|' || value === '|-') {
      const collected: string[] = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]!) || lines[i + 1] === '')) {
        i++;
        collected.push(lines[i]!.replace(/^\s+/, ''));
      }
      value = collected.join(value.startsWith('|') ? '\n' : ' ').trim();
    }
    fields.set(key, value);
  }
  return fields;
}

function parseSkill(file: string, source: Skill['source'], references: SkillReference[] = []): Skill | undefined {
  const raw = file.trim();
  const frontMatter = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
  if (!frontMatter) return undefined;
  const fields = parseFrontMatter(frontMatter[1]!);
  const name = unquote(fields.get('name') ?? '');
  const description = unquote(fields.get('description') ?? '');
  const rawTriggers = fields.get('triggers') ?? '';
  let triggers: string[] = [];
  try {
    const parsed: unknown = JSON.parse(rawTriggers);
    if (Array.isArray(parsed)) triggers = parsed.filter((item): item is string => typeof item === 'string');
  } catch { triggers = rawTriggers.replace(/^\[/, '').replace(/\]$/, '').split(',').map(unquote).filter(Boolean); }
  const instructions = raw.slice(frontMatter[0].length).trim().slice(0, MAX_SKILL_BYTES);
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(name) || !description || !instructions) return undefined;
  return { name, description, triggers: [...new Set(triggers.map(item => item.trim()).filter(Boolean))], instructions, source, score: 0, references };
}

async function listSkillReferences(skillFile: string): Promise<SkillReference[]> {
  const refDir = path.join(path.dirname(skillFile), 'references');
  let realRefDir: string;
  try {
    const stat = await fs.lstat(refDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return [];
    realRefDir = await fs.realpath(refDir);
  } catch {
    return [];
  }
  let entries: Array<{ name: string; isSymbolicLink(): boolean; isFile(): boolean }>;
  try { entries = await fs.readdir(refDir, { withFileTypes: true }); } catch { return []; }
  const refs: SkillReference[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith('.md')) continue;
    const candidate = path.join(realRefDir, entry.name);
    try {
      const realFile = await fs.realpath(candidate);
      if (isWithin(realRefDir, realFile) && (await fs.stat(realFile)).size <= MAX_SKILL_BYTES) {
        refs.push({ name: entry.name, filePath: realFile });
      }
    } catch { /* skip unreadable reference */ }
  }
  return refs;
}

async function listSkillFiles(root: string): Promise<string[]> {
  let realRoot: string;
  try { realRoot = await fs.realpath(root); } catch { return []; }
  const files: string[] = [];
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > 3 || files.length >= MAX_SKILL_FILES) return;
    let entries: Array<{ name: string; isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }>;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= MAX_SKILL_FILES || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const fullPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(fullPath, depth + 1);
      else if (entry.isFile() && entry.name === 'SKILL.md') {
        try {
          const realFile = await fs.realpath(fullPath);
          if (isWithin(realRoot, realFile) && (await fs.stat(realFile)).size <= MAX_SKILL_BYTES) files.push(realFile);
        } catch { /* skip unavailable files */ }
      }
    }
  };
  await walk(realRoot, 0);
  return files;
}

function normalize(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9+#.\s_-]/g, ' ').replace(/\s+/g, ' ').trim();
}

function scoreSkill(prompt: string, skill: Skill, workspaceHint = ''): number {
  const normalizedPrompt = ` ${normalize(prompt)} `;
  const normalizedWorkspace = workspaceHint ? ` ${normalize(workspaceHint)} ` : '';
  const terms = new Set(normalizedPrompt.split(/\s+/).filter(term => term.length > 1 && !stopWords.has(term)));
  const descTerms = new Set(normalize(skill.description).split(/\s+/).filter(term => term.length > 2 && !stopWords.has(term)));
  let score = 0;
  const namePhrase = normalize(skill.name.replace(/[-_]+/g, ' '));
  if (namePhrase && normalizedPrompt.includes(` ${namePhrase} `)) score += 6;
  const triggerTerms = new Set<string>();
  for (const trigger of skill.triggers) {
    const phrase = normalize(trigger);
    if (!phrase) continue;
    if (normalizedPrompt.includes(` ${phrase} `)) score += 6;
    if (normalizedWorkspace && normalizedWorkspace.includes(` ${phrase} `)) score += 0.75;
    for (const term of phrase.split(/\s+/)) if (term.length > 1 && !stopWords.has(term)) triggerTerms.add(term);
  }
  for (const term of triggerTerms) if (terms.has(term)) score += 1.25;
  let descHits = 0;
  for (const term of descTerms) if (terms.has(term)) descHits++;
  if (score > 0) score += descHits * 0.35;
  else if (descHits >= 2) score = descHits * 0.5;
  return score;
}

async function loadAllSkills(extensionRoot: string, workspaceRoot: string): Promise<Map<string, Skill>> {
  const roots: Array<{ path: string; source: Skill['source'] }> = [
    { path: path.join(extensionRoot, 'skills'), source: 'built-in' },
    { path: path.join(workspaceRoot, '.agents', 'skills'), source: 'workspace' },
    { path: path.join(workspaceRoot, '.superintelligence', 'skills'), source: 'workspace' }
  ];
  const byName = new Map<string, Skill>();
  for (const root of roots) {
    for (const file of await listSkillFiles(root.path)) {
      try {
        const refs = await listSkillReferences(file);
        const skill = parseSkill(await fs.readFile(file, 'utf8'), root.source, refs);
        if (!skill) continue;
        const key = skill.name.toLowerCase();
        const existing = byName.get(key);
        if (!existing || skill.source === 'workspace') byName.set(key, skill);
      } catch { /* a broken optional skill should not block a task */ }
    }
  }
  return byName;
}

export async function loadAlwaysOnSkills(extensionRoot: string, workspaceRoot: string): Promise<Skill[]> {
  const byName = await loadAllSkills(extensionRoot, workspaceRoot);
  return ALWAYS_ON_SKILLS.map(name => byName.get(name)).filter((skill): skill is Skill => !!skill);
}

export async function matchSkills(extensionRoot: string, workspaceRoot: string, prompt: string, workspaceHint = ''): Promise<Skill[]> {
  const byName = await loadAllSkills(extensionRoot, workspaceRoot);
  return [...byName.values()]
    .filter(skill => !ALWAYS_ON_SKILLS.includes(skill.name.toLowerCase()))
    .map(skill => ({ ...skill, score: scoreSkill(prompt, skill, workspaceHint) }))
    .filter(skill => skill.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, MAX_SKILLS_PER_TASK);
}

export async function listSkillCatalog(extensionRoot: string, workspaceRoot: string): Promise<Array<{ name: string; description: string; source: Skill['source'] }>> {
  const byName = await loadAllSkills(extensionRoot, workspaceRoot);
  return [...byName.values()]
    .map(skill => ({ name: skill.name, description: skill.description, source: skill.source }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadSkill(extensionRoot: string, workspaceRoot: string, skillName: string): Promise<{ skill: string; description: string; content: string }> {
  const byName = await loadAllSkills(extensionRoot, workspaceRoot);
  const skill = byName.get(skillName.trim().toLowerCase());
  if (!skill) {
    const available = [...byName.values()].map(item => item.name).sort().join(', ');
    throw new Error(`Unknown skill "${skillName}". Available skills: ${available || '(none)'}`);
  }
  const refsLine = skill.references.length
    ? `\n\nReference checklists (load on demand with load_skill_reference): ${skill.references.map(ref => ref.name).join(', ')}`
    : '';
  return { skill: skill.name, description: skill.description, content: `${skill.instructions}${refsLine}`.slice(0, MAX_SKILL_BYTES) };
}

export async function loadSkillReference(extensionRoot: string, workspaceRoot: string, skillName: string, referenceName?: string): Promise<{ skill: string; reference: string; content: string }> {
  const byName = await loadAllSkills(extensionRoot, workspaceRoot);
  const key = skillName.trim().toLowerCase();
  const skill = byName.get(key);
  if (!skill) {
    const available = [...byName.values()].map(item => item.name).sort().join(', ');
    throw new Error(`Unknown skill "${skillName}". Available skills: ${available || '(none)'}`);
  }
  if (!skill.references.length) {
    throw new Error(`Skill "${skill.name}" has no reference checklists.`);
  }
  const requested = referenceName?.trim();
  if (!requested) {
    if (skill.references.length === 1) {
      const only = skill.references[0]!;
      const content = (await fs.readFile(only.filePath, 'utf8')).slice(0, MAX_SKILL_BYTES);
      return { skill: skill.name, reference: only.name, content };
    }
    return {
      skill: skill.name,
      reference: '(index)',
      content: `Available reference checklists for ${skill.name}:\n${skill.references.map(ref => `- ${ref.name}`).join('\n')}\n\nCall load_skill_reference with "reference" set to one of these filenames.`
    };
  }
  const normalizedRef = requested.endsWith('.md') ? requested : `${requested}.md`;
  const match = skill.references.find(ref => ref.name.toLowerCase() === normalizedRef.toLowerCase());
  if (!match) {
    throw new Error(`Reference "${requested}" not found for skill "${skill.name}". Available: ${skill.references.map(ref => ref.name).join(', ')}`);
  }
  const content = (await fs.readFile(match.filePath, 'utf8')).slice(0, MAX_SKILL_BYTES);
  return { skill: skill.name, reference: match.name, content };
}

export function formatSkillsForPrompt(skills: Skill[]): string {
  let remaining = MAX_INSTRUCTIONS_PER_TASK;
  const sections: string[] = [];
  for (const skill of skills) {
    if (remaining <= 0) break;
    const refsLine = skill.references.length
      ? `\nReference checklists (load on demand with load_skill_reference): ${skill.references.map(ref => ref.name).join(', ')}`
      : '';
    const section = `### ${skill.name}\n${skill.description}${refsLine}\n\n${skill.instructions}`.slice(0, remaining);
    sections.push(section);
    remaining -= section.length;
  }
  return sections.join('\n\n');
}
