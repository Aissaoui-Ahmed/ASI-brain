# Security & Code Review Checklist

## High-Risk Checks
1. **Route Guards**: Confirm every non-public controller/route has `@UseGuards(...)` or auth middleware.
2. **IDOR / Tenant Isolation**: Verify queries filter by authenticated `req.user.id` / `req.user.tenantId` rather than trusting `params.userId` or `body.tenantId`.
3. **SQL / Path Injection**: Confirm parameterized ORM queries and validate/sanitize S3/MinIO object keys or local filesystem paths.
4. **CORS & Rate Limiting**: Reject `origin: '*'` when `credentials: true`; apply rate limiting on `/auth/*`, password resets, and webhooks.

## Finding Format
```markdown
### [High|Medium|Low] Short Title
- **Location:** `path/to/file.ts:MethodName`
- **Failure Mode:** What an attacker or edge case can trigger.
- **Minimal Fix:**
```ts
// concrete fix
```
```
