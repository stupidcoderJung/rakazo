# Formal Models (TLA-ts)

Bounded TLA+ specifications checked offline with `tla-ts` via `pnpm verify:models` (and in CI via `.github/workflows/formal-models.yml` only when `scripts/formal-models/**` or `pnpm-lock.yaml` change).

## Models

- `ai-consent.tla` — Migration from separate AI grants and declines to one decision per member, Space and recipient. See the assumptions below.
- `routine-tick.tla` — Two workers claiming one occurrence during a pause or watch replacement (`routine-watch.ts`, `run-routines.ts`, and the routine update route).
- `routine-lifecycle.tla` — Spent one-shot cleanup racing with subscription edits, rescheduling, and run transitions (`packages/adapters/src/routines/routine-end.ts`).
- `outbox.tla` — Mobile offline outbox coordinator (`packages/core/src/composer/outbox-coordinator.ts`), send reducer (`send-state.ts`), disk restore, and `(threadId, clientNonce)` idempotency.
- `screen-lease.tla` — Sandbox screen lease fencing (`packages/core/src/node/screen-lease.ts`) and supervisor slot allocation, warm/full release, failed teardown retry, and restart recovery (`infra/sandboxes/supervisor/src/supervisor-logic.ts`).
- `run-lease.tla` — Multi-worker run lease claiming, expiration takeover, graceful shutdown requeue, cancellation, and fenced finalization (`packages/adapters/src/runs/lifecycle/run-lifecycle.ts`).

## Guidelines

- Add models only for concurrency protocols where interleavings are hard to verify by unit tests alone.
- Keep each model fast (well under a second total) with bounded faults and explicit fairness for liveness properties.
- Register every model in `verify.mjs` with a `minDistinctStates` floor and deliberate regression mutations that fail with the expected invariant or liveness violation.
