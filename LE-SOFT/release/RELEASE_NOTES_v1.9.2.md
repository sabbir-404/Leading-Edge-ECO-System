# LE-SOFT 1.9.2

## Critical Security Fortification

- **Local Media Protocol Redesign:** Completely replaced raw path handling in `app-media://` with unguessable token-based grants (`app-media://grant/<token>?w=<id>`). Main process validates request origin, approved directory boundaries (`image-cache`, `temp`, `cad-cache`), path traversal sequences, and realpath symlinks. Tokens are strictly bound to individual BrowserWindow instances with explicit expiration and revocation.
- **TrueNAS Security Hardening:** Universal security triggers, row-level locking, and creator-role privilege sweeps across 75+ database relations protect PostgreSQL port 3001 and local REST APIs against unauthorized modification or role escalation.

## Database Idempotency & Replay Safety

- **Inventory Decrement RPC:** Implemented atomic `public.apply_inventory_decrement(operation_id, product_id, quantity)` with dedicated audit ledger table `public.inventory_decrement_operations` on TrueNAS (Migration 093) and Supabase Cloud. Row-level `FOR UPDATE` locking and `UNIQUE(operation_id)` prevent repeated stock deductions during ambiguous network retries.
- **MAKE Orders Outbox Deduplication:** Added `outbox_operation_id` to `public.make_orders` backed by partial unique index `idx_make_orders_outbox_operation_id` (Migration 094). Ambiguous timeouts during order submission resolve idempotently without duplicating manufacturing orders.
- **Fencing Trigger Semantics:** Corrected writer-fencing triggers on row-level `BEFORE DELETE` events to return `OLD`, ensuring deletion operations succeed cleanly without NULL suppression.

## Enterprise Accounting & Operations

- **Make Customer Ledger:** Added dedicated customer ledger views and detailed statement reporting with real-time balance calculations, transaction histories, and printable statements.
- **Tally Offsite Backup Automation:** Authored verified background backup script (`scripts/tally-offsite-backup.ps1`) for non-disruptive, scheduled synchronization of local Tally shares to encrypted cold storage.

## Verification & Build Standards

- **Vitest Suite:** 1,006 unit, integration, and security tests passed cleanly across 63 test suites with zero failures.
- **Code Quality:** ESLint zero errors and zero warnings; clean TypeScript compilation across renderer and Electron main process.
- **Installer Reliability:** Packaged NSIS installer `LESOFT-Setup-1.9.2.exe` verified across 4 bounded installer smoke tests (silent, spaces in path, fresh installation, and uninstall/reinstall).

