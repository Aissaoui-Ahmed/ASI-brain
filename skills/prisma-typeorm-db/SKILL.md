---
name: prisma-typeorm-db
description: "Prisma, TypeORM, SQL schema migrations, indexing, exact Decimal money types, N+1 query prevention, transactions, and Redis caching/queues. Use when authoring schemas, migrations, or database queries in Node.js backends."
triggers: [prisma, typeorm, migration, postgres, postgresql, mysql, mariadb, redis]
---

# Prisma, TypeORM & SQL Databases Skill

## Schema & Migrations (PostgreSQL / MySQL / MariaDB / SQL Server)
- Prefer additive, reversible migrations (`prisma migrate dev` / TypeORM migrations); never run destructive `DROP` or unbacked schema resets without explicit confirmation.
- Add explicit indexes (`@@index`) on foreign keys, status flags, timestamps, and columns used in frequent `WHERE`, `JOIN`, or `ORDER BY` queries.
- Use `Decimal` / exact numeric types for money and payment amounts—never `Float`.

## Query Performance & Redis
- Prevent N+1 queries using targeted `include`/`select` (Prisma) or `relations`/`QueryBuilder` (TypeORM), and paginate list endpoints (`take`/`skip` or cursor pagination).
- Wrap multi-step writes (e.g., orders + ledger + payment records) in atomic database transactions (`$transaction` / `QueryRunner`).
- Use Redis with explicit TTLs for caching, rate limiting, session state, and Bull/BullMQ background job queues.

## References
- Migration, indexing, transaction, and Redis patterns: [migration-and-indexing.md](./references/migration-and-indexing.md)
