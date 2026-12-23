---
name: security-and-code-review
description: "Senior security and code review checklist for NestJS/Express APIs covering route guards, IDOR, injection, CORS, rate limiting, and severity-ranked fixes. Use when reviewing backend PRs or auditing Node.js endpoints."
triggers: [security, idor, xss, sql injection, cors, rate limit, vulnerability, auth]
---

# Security & Senior Code Review Skill

## Security Checklist
- **Auth & Access Control:** Check every NestJS/Express route for missing guards, IDOR (users accessing records belonging to another `userId`/`tenantId`), and JWT expiration/secret hygiene.
- **Injection & Input Safety:** Reject raw string SQL interpolation, unvalidated file paths (S3/MinIO keys), and unsafe HTML rendering.
- **CORS & Rate Limiting:** Ensure CORS origins are explicitly allowlisted in production (never `*` with credentials) and sensitive endpoints (`/auth`, webhooks, public APIs) have rate limiting.

## Review Output Format
- Prioritize findings by severity (`High`, `Medium`, `Low`), cite exact file/method locations, explain the failure mode, and provide a minimal TypeScript/SQL fix.

## References
- Detailed review checklist & report template: [review-checklist.md](./references/review-checklist.md)
