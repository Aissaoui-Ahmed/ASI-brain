---
name: docker-coolify-devops
description: "Docker multi-stage builds, Docker Compose networking, Coolify, Nginx reverse proxying, Hetzner, Cloudflare, and GitHub Actions CI/CD. Use when containerizing Node.js services or deploying behind Nginx/Coolify."
triggers: [docker, docker-compose, coolify, nginx, hetzner, cloudflare, github actions]
---

# Docker, Coolify & Linux DevOps Skill

## Docker & Docker Compose
- Use multi-stage builds (`node:20-alpine` or slim) so production images only contain compiled `dist/` and production dependencies.
- Run Node.js containers as a non-root user (`USER node`), include `.dockerignore` (`node_modules`, `.git`, `.env`, `dist`), and define `HEALTHCHECK` endpoints.
- In `docker-compose.yml`, use named volumes for persistent data (PostgreSQL, MySQL, Redis, MinIO), internal bridge networks, and `restart: unless-stopped`.

## Coolify, Nginx, Hetzner & Cloudflare
- Bind internal container ports to `127.0.0.1` or internal Docker networks behind Coolify / Nginx / Nginx Proxy Manager with Let's Encrypt SSL.
- Forward real client headers (`X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`) and configure WebSocket `Upgrade` / `Connection` headers in Nginx reverse proxies.
- Automate builds/tests via GitHub Actions before deploying to Ubuntu/Hetzner servers.

## Assets
- Multi-stage Node.js Dockerfile template: [Dockerfile.node](./assets/Dockerfile.node)
- Nginx reverse proxy & WebSocket config template: [nginx-proxy.conf](./assets/nginx-proxy.conf)
