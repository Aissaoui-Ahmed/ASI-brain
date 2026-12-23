const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return loopbackHosts.has(host) || host === '::1';
}

/** Require an http(s) URL. Plain HTTP is allowed only for loopback hosts. */
export function assertHttpServiceUrl(value: string, purpose: string): URL {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error(`${purpose} must be an HTTP or HTTPS URL.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${purpose} must use HTTP or HTTPS.`);
  }
  if (url.username || url.password) {
    throw new Error(`Do not put credentials in the ${purpose} URL.`);
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error(`${purpose} may use HTTP only for localhost. Use HTTPS for remote hosts.`);
  }
  return url;
}
