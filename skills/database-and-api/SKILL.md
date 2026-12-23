---
name: database-and-api
description: "Guidelines for safe database inspection, parameterized queries, indexing, and resource-oriented REST API design. Use when designing SQL/NoSQL schemas, reviewing queries, or building paginated and rate-limited API endpoints."
triggers: [database, sql, nosql, rest api, schema, query, pagination, endpoint]
---

# Database & API Skill

## Database Safety
- Prefer read-only inspection first; ask for explicit confirmation before destructive operations (`DROP`, `TRUNCATE`, `DELETE` without `WHERE`, or unbacked schema migrations).
- Use parameterized queries/prepared statements—never concatenate untrusted strings into SQL or NoSQL queries.
- Index columns used in frequent `WHERE`, `JOIN`, and `ORDER BY` clauses, and check query plans on heavy queries.

## API Design
- Keep endpoints resource-oriented, idempotent where appropriate, and documented (OpenAPI/schema).
- Enforce pagination, rate limiting/timeouts, and clear auth/authorization checks on protected routes.
