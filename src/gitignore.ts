export interface GitignoreFile {
  dir: string;
  rules: string[];
}

function globToRegExp(rule: string): string {
  let out = '';
  for (let i = 0; i < rule.length; i++) {
    const ch = rule[i]!;
    if (ch === '*' && rule[i + 1] === '*') {
      out += '.*';
      i++;
      if (rule[i + 1] === '/') i++;
      continue;
    }
    if (ch === '*') { out += '[^/]*'; continue; }
    if (ch === '?') { out += '[^/]'; continue; }
    if (ch === '[') {
      const close = rule.indexOf(']', i + 1);
      if (close > i + 1) {
        out += rule.slice(i, close + 1);
        i = close;
        continue;
      }
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

export function ignoredByRootGitignore(relative: string, rules: string[]): boolean {
  return ignoredByGitignores(relative, [{ dir: '', rules }]);
}

export function ignoredByGitignores(relative: string, ignoreFiles: GitignoreFile[]): boolean {
  const normalized = relative.replace(/\\/g, '/');
  let ignored = false;
  for (const file of ignoreFiles) {
    const prefix = file.dir ? `${file.dir.replace(/\\/g, '/').replace(/\/$/, '')}/` : '';
    if (prefix && normalized !== file.dir && !normalized.startsWith(prefix)) continue;
    const local = prefix ? normalized.slice(prefix.length) : normalized;
    for (const raw of file.rules) {
      let rule = raw.trim();
      if (!rule || rule.startsWith('#')) continue;
      const negated = rule.startsWith('!');
      if (negated) rule = rule.slice(1);
      const dirOnly = rule.endsWith('/');
      const leadingSlash = rule.startsWith('/');
      rule = rule.replace(/^\//, '').replace(/\/$/, '');
      if (!rule) continue;
      const anchored = leadingSlash || rule.includes('/');
      const simple = globToRegExp(rule);
      const re = new RegExp(`${anchored ? '^' : '(^|/)'}${simple}${dirOnly ? '(/|$)' : '($|/)'}`);
      if (re.test(local)) ignored = !negated;
    }
  }
  return ignored;
}
