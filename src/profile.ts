import * as os from 'node:os';
import * as vscode from 'vscode';
import { Profile } from './types';

const known: Array<[string, string]> = [
  ['package.json', 'JavaScript/TypeScript'], ['tsconfig.json', 'TypeScript'], ['pyproject.toml', 'Python'],
  ['requirements.txt', 'Python'], ['Pipfile', 'Python'], ['Cargo.toml', 'Rust'], ['go.mod', 'Go'],
  ['pom.xml', 'Java'], ['build.gradle', 'Java/Kotlin'], ['build.gradle.kts', 'Kotlin'],
  ['*.csproj', 'C#/.NET'], ['*.sln', 'C#/.NET'], ['composer.json', 'PHP'], ['Gemfile', 'Ruby'],
  ['pubspec.yaml', 'Dart/Flutter'], ['Package.swift', 'Swift'], ['Makefile', 'Make'], ['CMakeLists.txt', 'C/C++']
];

// These values do not change during an extension host session; avoid querying
// the runtime afresh for each coding request.
const stableOs = `${os.platform()} ${os.release()} (${os.arch()})`;
const stableEditor = `${vscode.env.appName} ${vscode.version}`;

export async function discoverProfile(folder: vscode.WorkspaceFolder): Promise<Profile> {
  const found = new Set<string>();
  for (const [pattern, language] of known) {
    const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, `**/${pattern}`), '**/{node_modules,.git,dist,build,target,vendor}/**', 3);
    if (files.length) found.add(language);
  }
  const manifests = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/{package.json,pyproject.toml,requirements.txt,Cargo.toml,go.mod,pom.xml,build.gradle,build.gradle.kts,composer.json,Gemfile,pubspec.yaml,Package.swift,*.csproj,*.sln}'), '**/{node_modules,.git,dist,build,target,vendor}/**', 100);
  const hints: string[] = [];
  for (const uri of manifests.slice(0, 80)) {
    try {
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8').slice(0, 30000);
      const rel = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/');
      if (uri.path.endsWith('package.json')) {
        const p = JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; engines?: Record<string, string> };
        for (const [name, version] of Object.entries({ ...p.dependencies, ...p.devDependencies }).slice(0, 20)) hints.push(`${rel}: ${name}@${version}`);
        if (p.engines?.node) hints.push(`${rel}: Node ${p.engines.node}`);
      } else {
        const versionLines = text.split(/\r?\n/).filter(line => /(^|\s)(version|python_requires|go|rust-version)\s*[=><]/i.test(line)).slice(0, 5);
        for (const line of versionLines) hints.push(`${rel}: ${line.trim()}`);
      }
    } catch { /* malformed or unreadable manifests are omitted */ }
  }
  const tools: string[] = [];
  if (found.has('JavaScript/TypeScript')) tools.push('npm/pnpm/yarn (from project manifests)');
  if (found.has('Python')) tools.push('pip/uv/poetry (from project manifests)');
  if (found.has('Rust')) tools.push('cargo');
  if (found.has('Go')) tools.push('go');
  return {
    os: stableOs,
    editor: stableEditor,
    languages: [...found].sort(), tools,
    manifests: manifests.slice(0, 100).map(uri => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/')),
    dependencyHints: hints.slice(0, 100)
  };
}

export function formatProfile(profile: Profile, includeStableInfo = true): string {
  return [
    ...(includeStableInfo ? [`Operating system: ${profile.os}`, `Editor: ${profile.editor}`] : []),
    `Detected languages: ${profile.languages.join(', ') || 'unknown'}`,
    `Tools inferred from project files (not runtime-verified): ${profile.tools.join(', ')}`,
    `Project manifests: ${profile.manifests.join(', ') || 'none found'}`,
    'Dependency/version hints:', ...(profile.dependencyHints.length ? profile.dependencyHints.map(h => `  - ${h}`) : ['  - none found'])
  ].join('\n');
}
