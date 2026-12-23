import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { ignoredByGitignores, type GitignoreFile } from './gitignore';
import { secretPathPattern } from './secretPaths';

const excludedNames = new Set(['.git', '.superintelligence', '.env', 'dist', 'build', 'target', 'coverage', '.venv', 'venv', '.next', '.turbo', '.aws', '.ssh', '.azure', '.config']);

export function shouldSkipSandboxEntry(relativePath: string, entryName: string): boolean {
  const relative = relativePath.replace(/\\/g, '/');
  if (excludedNames.has(entryName) || /^\.env\./.test(entryName)) return true;
  if (secretPathPattern.test(relative) || secretPathPattern.test(entryName)) return true;
  if (/(^|\.)secrets?(\.|$)/i.test(entryName)) return true;
  if (/^\.(npmrc|pypirc|netrc|dockercfg|dockerconfigjson)$/i.test(entryName)) return true;
  if (/(^|\/)(credentials?|token|secret)[^/]*\.(json|ya?ml|txt|conf|ini)$/i.test(relative)) return true;
  if (/(^|\/)(\.aws|\.ssh|\.azure)(\/|$)/i.test(relative)) return true;
  return false;
}

async function readIgnoreFile(filePath: string, dir: string): Promise<GitignoreFile | undefined> {
  try {
    const rules = (await fs.readFile(filePath, 'utf8')).split(/\r?\n/);
    return { dir, rules };
  } catch {
    return undefined;
  }
}

export async function copyWorkspace(source: string, target: string): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  const ignoreFiles: GitignoreFile[] = [];
  const rootIgnore = await readIgnoreFile(path.join(source, '.gitignore'), '');
  if (rootIgnore) ignoreFiles.push(rootIgnore);

  async function walk(from: string, to: string): Promise<void> {
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const src = path.join(from, entry.name);
      const dst = path.join(to, entry.name);
      const relative = path.relative(source, src).replace(/\\/g, '/');
      if (shouldSkipSandboxEntry(relative, entry.name)) continue;
      if (ignoredByGitignores(relative, ignoreFiles)) continue;
      const stat = await fs.lstat(src);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        const nested = await readIgnoreFile(path.join(src, '.gitignore'), relative);
        if (nested) ignoreFiles.push(nested);
        await fs.mkdir(dst, { recursive: true });
        await walk(src, dst);
      } else if (stat.isFile()) {
        await fs.copyFile(src, dst);
      }
    }
  }
  await walk(source, target);
}

export async function detectJsTestCommand(root: string): Promise<string> {
  const exists = async (name: string) => {
    try { await fs.access(path.join(root, name)); return true; } catch { return false; }
  };
  if (await exists('bun.lockb') || await exists('bun.lock')) return 'bun test';
  if (await exists('pnpm-lock.yaml')) return 'pnpm test';
  if (await exists('yarn.lock')) return 'yarn test';
  return 'npm test';
}
