export const secretPathPattern = /(^|\/)(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|\.dockercfg|\.dockerconfigjson|.*\.(pem|key|p12|pfx|keystore|ppk)|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials(\.json)?|secrets?\.[^/]+)$/i;
export const secretTextPattern = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*['"]?[A-Za-z0-9_./+=-]{16,}/i;
