---
name: nestjs-backend
description: "NestJS and TypeScript Node.js backend architecture, DTO validation, Swagger docs, JWT/RBAC guards, Socket.IO auth, and global exception filters. Use when building or modifying NestJS modules, controllers, services, or gateways."
triggers: [nestjs backend, nest backend, dto, validationpipe, typeorm, prisma]
---

# NestJS & Node.js Backend Skill

## Architecture & Modules
- Follow NestJS modular architecture: keep controllers thin (HTTP routing/DTO parsing only) and isolate business logic in injectable services.
- Use strict TypeScript (`strict: true` conventions); avoid `any` and type all DTOs, responses, and service contracts.
- Validate all incoming requests with `class-validator` + `class-transformer` (`ValidationPipe` with `whitelist: true` and `forbidNonWhitelisted: true`).

## APIs, Auth & Real-Time
- Document REST endpoints cleanly with `@nestjs/swagger` (`@ApiTags`, `@ApiOperation`, `@ApiResponse`).
- Enforce Guards (`JwtAuthGuard`, `RolesGuard`) at controller/route boundaries; never trust client-supplied user IDs or roles.
- For Socket.IO / WebSockets, authenticate handshake tokens, scope events by rooms, and handle disconnects cleanly.
- Use global exception filters and structured error responses without leaking stack traces in production.

## References & Assets
- Validation, guards, and WebSocket auth patterns: [validation-and-guards.md](./references/validation-and-guards.md)
- Global HTTP exception filter template: [http-exception.filter.ts](./assets/http-exception.filter.ts)
