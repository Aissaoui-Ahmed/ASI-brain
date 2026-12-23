# Migrations, Indexing, Transactions & Redis Reference

## Exact Monetary Types
- Prisma: `amount Decimal @db.Decimal(12, 2)`
- TypeORM: `@Column({ type: 'decimal', precision: 12, scale: 2 })`
- Never use `Float` / `DOUBLE` for balances, prices, or ledger entries.

## Indexing & N+1 Prevention
- Add composite indexes matching frequent query filters and sort order, e.g. `@@index([tenantId, status, createdAt])`.
- Always pass `take` and `skip` (or cursor) on list queries and select only required fields (`select` / `include`).

## Atomic Multi-Step Writes
- Prisma: `await prisma.$transaction(async (tx) => { ... })`
- TypeORM: `await dataSource.transaction(async (manager) => { ... })`

## Redis Hygiene
- Always configure a `TTL` (`EX` seconds) for cache entries and session tokens.
- Namespace keys by environment and domain (`app:prod:ratelimit:{ip}`).
