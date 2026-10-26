# Agent Guidelines

- Read [PROJECT-HANDOFF.md](./PROJECT-HANDOFF.md) before starting project work;
  consult [README.md](./README.md) for setup and user-facing behavior.
- Preserve existing browser data. Never clear storage, upload ledger records,
  expose the repository publicly, provision cloud resources, or incur costs
  without explicit user approval.
- The app is local-first: React + TypeScript + Vite, with IndexedDB persistence
  and PWA support. Do not imply that hosting provides login, cloud sync, or
  multi-user data isolation.
- Treat the app as mobile-first. For every requested design or UI change,
  prioritize a clear, usable small-screen experience before adapting it to
  desktop; consider touch targets, readable hierarchy, and avoiding unnecessary
  horizontal scrolling.
- Keep changes surgical. Preserve financial calculations and linked-record
  behavior; add or update focused tests for behavior changes.
- Before finishing code changes, run the relevant checks; the project commands
  are `npm test`, `npm run lint`, and `npm run build`.
- Update the handoff when a roadmap decision, milestone status, or next step
  changes. Avoid duplicating its roadmap here.
