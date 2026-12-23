---
name: react-vite-frontend
description: "React and Vite TypeScript frontend patterns, Axios service modules, async loading/error/empty states, safe VITE_* env usage, and isolated jsPDF generation. Use when building or refactoring React + Vite client apps."
triggers: [react, vite, tsx, jsx, frontend, component, tailwind, spa]
---

# React & Vite Frontend Skill

## Structure & TypeScript
- Build focused, strongly typed functional components in TypeScript; share API response/request types with the backend where possible.
- Keep API calls encapsulated in dedicated Axios service modules with interceptors for auth tokens and error normalization.

## State, UX & Performance
- Explicitly handle `loading`, `error`, and `empty` states on every async view.
- Avoid exposing private keys in `VITE_*` environment variables (only public client configs belong in Vite bundles).
- Keep PDF generation (`jsPDF` / `AutoTable`) cleanly isolated in utility modules with proper pagination and layout checks.

## References & Assets
- Async UI states & PDF utility checklist: [async-state-patterns.md](./references/async-state-patterns.md)
- Typed Axios client starter template: [api-client.ts](./assets/api-client.ts)
