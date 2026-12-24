# GRAHAK AI — Manual Deployment Checklist (NO DEPLOYMENT PERFORMED)

> **Status:** Local implementation only. Do **NOT** deploy, commit, push, merge, or change production settings without explicit owner approval.

## 1. Environment Variables Required (Render Backend)

Set these on the `ganeshtrades1` Render service (never commit real secret values):

| Variable | Recommended Value | Notes |
| --- | --- | --- |
| `GRAHAK_AI_PROVIDER` | `openrouter` | Set to `offline` to force deterministic fallback only |
| `OPENROUTER_API_KEY` | *(secret, `sync: false`)* | Backend-only; never expose in frontend / `VITE_*` |
| `OPENROUTER_MODEL` | `openrouter/free` | Configurable; free models vary in availability |
| `GRAHAK_SIMULATION_LIMIT` | `100` | Clamped to `1..100` |
| `GRAHAK_MAX_CONCURRENCY` | `3` | Clamped to `1..5` to protect backend rate limits |
| `GRAHAK_READ_ONLY` | `true` | Always forced `true` when `NODE_ENV=production` |

## 2. Vercel (Frontend) Configuration
- No new required frontend secrets (OpenRouter runs strictly on the backend).
- Confirm `VITE_API_URL=https://ganeshtrades1.onrender.com/api`.
- Optional: `VITE_CLARITY_PROJECT_ID` (see `docs/CLARITY_SETUP.md`).

## 3. Render (Backend) Configuration
- Declarations added to `render.yaml` (`OPENROUTER_API_KEY` marked `sync: false`).
- Health check remains `/api/health`.
- Existing rate limit (`200 req / 15 min` on `/api/`) remains active; GRAHAK caches catalog reads and batches AI calls (`10` personas/batch).

## 4. MongoDB Configuration
- Uses existing `MONGODB_URI` connection.
- New collection: `grahaktestruns` (indexes on `runId` unique, `status`, `createdAt`).
- New AuditLog enum entries (`grahak_run_start`, `grahak_run_pause`, `grahak_run_resume`, `grahak_run_cancel`, entity `grahak_test_run`). No migration required.

## 5. OpenRouter Configuration
- Endpoint: `https://openrouter.ai/api/v1/chat/completions`.
- If `OPENROUTER_API_KEY` is omitted or `openrouter/free` is unavailable/rate-limited, GRAHAK AI automatically falls back to the deterministic offline engine without crashing.

## 6. Admin Authorization & Security Checks
- All `/api/grahak/*` routes enforce `protect, authorize('admin')`.
- Frontend route `/admin/grahak` is wrapped in `AdminOnlyRoute` (hidden from managers/customers/workers).
- Verify unauthenticated `GET /api/grahak/status` returns `401`.
- Verify customer/manager `GET /api/grahak/status` returns `403`.
- Verify `POST /api/grahak/runs` with `{ readOnly: false }` returns `403`.
- Verify `POST /api/grahak/runs` with non-allowlisted `targetUrl` (e.g. `http://127.0.0.1`) returns `403`.

## 7. Build & Test Commands
```bash
# Backend syntax & tests
node --check backend/server.js
npm --workspace=backend test

# Frontend lint, tests & production build
npm --workspace=frontend run lint
npm --workspace=frontend test
npm --workspace=frontend run build
```

## 8. Rollback Instructions
1. Disable/remove `GRAHAK_AI_PROVIDER` or set `GRAHAK_AI_PROVIDER=offline` on Render.
2. Revert the minimal additive mounts in `backend/server.js`, `backend/models/AuditLog.js`, `frontend/src/App.jsx`, `frontend/src/layouts/AdminLayout.jsx`, and `frontend/src/services/api.js`.
3. Optionally drop the isolated `grahaktestruns` collection if no historical reports are needed. Zero existing customer/order/inventory/Khata collections are touched.
