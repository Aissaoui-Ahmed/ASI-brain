---
name: devops-and-cloud
description: "General container hygiene, least-privilege cloud IAM/RBAC, environment isolation, and clean Git workflows. Use when configuring Dockerfiles, cloud deployments across AWS/GCP/Azure, or reviewing deployment changes."
triggers: [dockerfile, container, iam, rbac, aws, gcp, azure, deploy, ci/cd]
---

# DevOps & Cloud Skill

## Containers & Orchestration
- Use slim/distroless base images, pin versions, and run containers as non-root users when possible.
- Keep `Dockerfile` layers ordered from least to most frequently changing and use `.dockerignore`.
- Never bake secrets or `.env` files into container images.

## Cloud (AWS / GCP / Azure) & Git
- Scope IAM/RBAC permissions to least privilege and isolate environment configs (`dev`, `staging`, `prod`).
- Check `git status` and `git diff` before staging; keep commits focused and avoid committing build artifacts or credentials.
