import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { secretPathPattern, secretTextPattern } from './secretPaths';

export { secretPathPattern, secretTextPattern };
export const excludedGlob = '**/{.git,.superintelligence,node_modules,dist,build,target,coverage,vendor,.venv,venv,__pycache__,.next,.turbo,.aws,.ssh,.azure}/**';
export const binaryExtPattern = /\.(png|jpe?g|gif|ico|pdf|zip|gz|7z|rar|exe|dll|so|dylib|bin|lockb|woff2?|ttf|mp[34]|class|jar|wasm)$/i;

export function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').trim().replace(/^\.\//, '');
}

export function validRelativePath(folder: vscode.WorkspaceFolder, value: string, allowInternalSkills = false): vscode.Uri | undefined {
  const candidate = normalizeRelativePath(value);
  if (!candidate || candidate.startsWith('/') || /^[A-Za-z]:/.test(candidate) || candidate.split('/').some(part => !part || part === '..' || part === '.')) return undefined;
  if (candidate.includes('\0') || candidate.startsWith('.git/') || candidate === '.git') return undefined;
  if (!allowInternalSkills && (candidate === '.superintelligence' || candidate.startsWith('.superintelligence/'))) return undefined;
  if (candidate.split('/').some(part => ['node_modules', 'dist', 'build', 'target', 'coverage', '.venv', 'venv'].includes(part))) return undefined;
  if (binaryExtPattern.test(candidate)) return undefined;
  if (secretPathPattern.test(candidate)) return undefined;
  if (/(^|\/)(\.aws|\.ssh|\.azure)(\/|$)/i.test(candidate)) return undefined;
  return vscode.Uri.joinPath(folder.uri, candidate);
}

/** Validates a workspace-relative path and checks resolved parents/targets against symlink escapes. */
export async function verifyWorkspaceTarget(folder: vscode.WorkspaceFolder, rawPath: string, allowInternalSkills = false): Promise<vscode.Uri | undefined> {
  const candidate = normalizeRelativePath(rawPath);
  const target = validRelativePath(folder, candidate, allowInternalSkills);
  if (!target) return undefined;
  const rootPath = path.resolve(folder.uri.fsPath);
  const resolved = path.resolve(rootPath, candidate);
  if (!isWithin(rootPath, resolved) || resolved === rootPath) return undefined;
  try {
    const realRoot = await fs.realpath(rootPath);
    let parent = path.dirname(resolved);
    while (parent !== rootPath && parent !== path.dirname(parent)) {
      try { await fs.access(parent); break; } catch { parent = path.dirname(parent); }
    }
    const realParent = await fs.realpath(parent);
    if (!isWithin(realRoot, realParent)) return undefined;
    try {
      const realTarget = await fs.realpath(resolved);
      if (!isWithin(realRoot, realTarget)) return undefined;
    } catch { /* target does not exist yet; verified through realParent */ }
    return target;
  } catch {
    return undefined;
  }
}

export function containsSecretText(text: string): boolean {
  return secretTextPattern.test(text);
}
