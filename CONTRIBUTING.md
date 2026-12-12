# Contributing & Multi-Laptop Git Workflow

This guide defines how to work cleanly across multiple Windows development laptops without committing secrets, machine-specific paths, or noisy generated build outputs.

## 1. Repository Boundaries

- **This repository:** `https://github.com/sabbir-404/Leading-Edge-ECO-System.git`
- **Separate repository (do NOT merge or nest `.git`):** `Dev-Leading-Edge` (e.g., quotation portal unification worktree). Keep each repository independent.
- **Frozen release artifacts:** Never overwrite frozen `release/LESOFT-Setup-1.9.2.exe` or protected baseline branches without explicit authorization.

## 2. Switching Between Laptops Safely

When moving from **Laptop #1** to **Laptop #2**:

1. **Pull latest changes** on your active development branch (never force-push shared history):
   ```powershell
   git fetch origin
   git checkout chore/phase1c4-jwt-fail-closed
   git pull --ff-only origin chore/phase1c4-jwt-fail-closed
   ```
2. **Install exact locked dependencies** inside `LE-SOFT`:
   ```powershell
   cd LE-SOFT
   npm ci
   ```
   - Never use NTFS directory junctions or manually copied `node_modules` across laptops (`better-sqlite3` and Electron binaries depend on Node/Electron ABI).
   - If Electron runtime installation fails behind a firewall, or you run Node unit tests after an Electron rebuild, follow the CI sequence:
     ```powershell
     npm ci --ignore-scripts
     node node_modules/electron/install.js
     npm rebuild better-sqlite3
     ```
3. **Copy local environment templates** (`LE-SOFT/.env.development.local`, etc.) — see [Environment Variables Reference](docs/ENVIRONMENT_VARIABLES.md).
4. **Rebuild gitignored generated outputs** before running or packaging Electron:
   ```powershell
   npm run build:check
   npm run electron:build:main
   ```

## 3. Generated Files Policy

The following outputs are deliberately excluded by `.gitignore` to eliminate churn across workstations:

- `LE-SOFT/resource/` (rebuilt by `npm run build` / `npm run build:check`)
- `LE-SOFT/dist-electron/` (stale/generated bundle dir)
- `LE-SOFT/core/main.cjs`, `LE-SOFT/core/app-main.cjs`, `LE-SOFT/core/preload.cjs` (rebuilt by `npm run electron:build:main`)
- `LE-SOFT/release/*` installers & unpacked directories (except `LE-SOFT/release/*.md` and `LE-SOFT/release/FINAL_DEPLOYMENT_READINESS/**`)
- `*.dpapi`, `.env*.local`, `*.dump`, `*.sqlite*`, `*.db`, `__pycache__/`, `.vscode/*` (except `.vscode/extensions.json`)

Do **not** force-add (`git add -f`) generated bundles, build caches, `.dpapi` blobs, or database dumps.

## 4. Security & Secret Hygiene Rules

Never commit:

- Cloudflare Access credentials (`CF_ACCESS_CLIENT_SECRET`, tokens)
- Field encryption keys (`LE_FIELD_ENCRYPTION_KEY`, `LE_LEGACY_FIELD_ENCRYPTION_KEY`) or `.dpapi` files
- PostgreSQL, MySQL, SSH, or authenticator passwords
- Supabase `service_role` keys or live project `anon` JWTs
- Customer/employee CSVs (`Comapny Data/`), SQL/custom dumps (`*.dump`), or local SQLite databases
- Personal home directory paths (`C:\Users\<user>\...`, `/Users/<user>/...`) in application code or scripts

> **Cross-workstation DPAPI warning:** `*.dpapi` ciphertext protected via Windows DPAPI is machine/user-scoped. Provision the raw `LE_FIELD_ENCRYPTION_KEY` via the approved operator channel on each laptop; never copy `.dpapi` files between machines.

## 5. Pre-Push Verification Checklist

Before committing and pushing from any laptop, run in `LE-SOFT/`:

```powershell
npm run lint
npm test
npm run test:pg
npm run build:check
npx tsc --noEmit -p tsconfig.electron.json
npm run electron:build:main
```

Confirm `git status` shows no unintended `.env` files, dumps, secrets, or generated outputs, then commit cleanly by concern (e.g., desktop code, migrations/scripts, docs) and push:

```powershell
git push origin <your-branch>
```

> **CI Trigger Note:** `.github/workflows/ci.yml` automatically triggers on pushes to `main`, `staging`, `feat/**`, `fix/**`, and `codex/**`, as well as pull requests targeting `main` or `staging`, and via manual `workflow_dispatch`. Pushes to `chore/*` do not trigger push CI automatically until opened as a PR or dispatched manually.
