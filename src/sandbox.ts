import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { copyWorkspace, detectJsTestCommand } from './sandboxCopy';
import { EditProposal } from './types';
import { isWithin, normalizeRelativePath } from './workspaceSafety';

export { copyWorkspace } from './sandboxCopy';
export interface DetectedTest { label: string; command: string; }

export async function detectTests(root: string): Promise<DetectedTest[]> {
  const result: DetectedTest[] = [];
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    if (pkg.scripts?.test && pkg.scripts.test !== 'echo "Error: no test specified" && exit 1') {
      const command = await detectJsTestCommand(root);
      result.push({ label: 'package.json test script', command });
    }
  } catch { /* absent or invalid */ }
  try { await fs.access(path.join(root, 'pytest.ini')); result.push({ label: 'pytest.ini', command: 'pytest -q' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'pyproject.toml')); const t = await fs.readFile(path.join(root, 'pyproject.toml'), 'utf8'); if (/\[tool\.pytest|pytest/i.test(t)) result.push({ label: 'pyproject pytest configuration', command: 'pytest -q' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'Cargo.toml')); result.push({ label: 'Cargo.toml', command: 'cargo test' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'go.mod')); result.push({ label: 'go.mod', command: 'go test ./...' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'go.work')); if (!result.some(x => x.command === 'go test ./...')) result.push({ label: 'go.work', command: 'go test ./...' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'pom.xml')); result.push({ label: 'pom.xml', command: 'mvn test' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'gradlew')); result.push({ label: 'gradlew', command: './gradlew test' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'build.gradle')); if (!result.some(x => x.command === './gradlew test')) result.push({ label: 'build.gradle', command: 'gradle test' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'build.gradle.kts')); if (!result.some(x => x.command === './gradlew test')) result.push({ label: 'build.gradle.kts', command: 'gradle test' }); } catch { /* optional */ }
  try { await fs.access(path.join(root, 'dotnet-tools.json')); result.push({ label: 'dotnet-tools.json', command: 'dotnet test' }); } catch { /* optional */ }
  if (!result.some(x => x.command === 'dotnet test')) {
    try { const entries = await fs.readdir(root); if (entries.some(name => name.endsWith('.sln') || name.endsWith('.csproj'))) result.push({ label: '.NET solution/project', command: 'dotnet test' }); } catch { /* optional */ }
  }
  return result;
}

function runProcess(runtime: string, args: string[], cwd: string, output: vscode.OutputChannel, containerName: string, captured?: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(runtime, args, { cwd, windowsHide: true, shell: false });
    const timeout = setTimeout(() => {
      const msg = '\n[Sandbox] Command timed out after 20 minutes; stopping the container runtime process.';
      output.appendLine(msg);
      captured?.push(msg);
      const stopper = spawn(runtime, ['stop', '--time', '2', containerName], { windowsHide: true, shell: false, stdio: 'ignore' });
      stopper.on('error', error => output.appendLine(`[Sandbox] Could not send stop request: ${String(error)}`));
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    }, 20 * 60 * 1000);
    timeout.unref();
    const record = (chunk: Buffer) => {
      const text = chunk.toString();
      output.append(text);
      if (captured) captured.push(text);
    };
    child.stdout.on('data', record);
    child.stderr.on('data', record);
    child.on('error', reject);
    child.on('close', code => { clearTimeout(timeout); resolve(code ?? 1); });
  });
}

async function applyStagedEditsToCopy(projectCopy: string, stagedEdits: EditProposal[]): Promise<void> {
  const root = path.resolve(projectCopy);
  for (const edit of stagedEdits) {
    const rel = normalizeRelativePath(edit.path);
    if (!rel) continue;
    const target = path.resolve(root, rel);
    if (!isWithin(root, target) || target === root) continue;
    if (edit.operation === 'delete') {
      await fs.rm(target, { force: true });
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, edit.content, 'utf8');
    }
  }
}

export async function runInSandbox(
  folder: vscode.WorkspaceFolder,
  command: string,
  label: string,
  output: vscode.OutputChannel,
  options?: { stagedEdits?: EditProposal[]; capture?: { output: string } }
): Promise<number> {
  const cfg = vscode.workspace.getConfiguration('superintelligence');
  const runtime = cfg.get<'docker' | 'podman'>('sandboxRuntime', 'docker');
  const image = cfg.get<string>('sandboxImage', '').trim();
  if (!image) throw new Error('Sandbox is not configured. Set superintelligence.sandboxImage to a trusted Linux image with the project test tools and dependencies. No command was run.');

  const sandboxRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'superintelligence-sandbox-'));
  const projectCopy = path.join(sandboxRoot, 'workspace');
  const containerName = `superintelligence-${crypto.randomUUID()}`;
  try {
    await copyWorkspace(folder.uri.fsPath, projectCopy);
    if (options?.stagedEdits?.length) await applyStagedEditsToCopy(projectCopy, options.stagedEdits);
    const network = cfg.get<'bridge' | 'none'>('sandboxNetwork', 'none');
    const args = [
      'run', '--rm', '--name', containerName, '--network', network, '--workdir', '/workspace',
      '--mount', `type=bind,source=${projectCopy},target=/workspace`,
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=1g',
      '--pids-limit=256', '--memory=4g', '--cpus=2',
      '--', image, 'sh', '-lc', command
    ];
    output.appendLine(`\n[Sandbox] ${label}: ${command}`);
    output.appendLine(`[Sandbox] Runtime: ${runtime}; network: ${network}; temporary workspace copy; image: ${image}`);
    output.appendLine('[Sandbox] Output follows. The temporary copy will be deleted when the command finishes.\n');
    const captured: string[] | undefined = options?.capture ? [] : undefined;
    const code = await runProcess(runtime, args, sandboxRoot, output, containerName, captured);
    if (options?.capture && captured) options.capture.output = captured.join('');
    output.appendLine(`\n[Sandbox] Exit code: ${code}`);
    return code;
  } finally {
    await fs.rm(sandboxRoot, { recursive: true, force: true });
  }
}
