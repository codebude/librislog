# Developer Setup

For contributors who want to build from source or run individual services locally.

## Docker Compose (Local Builds)

Build and run both services from local source using the development compose file:

```bash
docker compose -f docker-compose.dev.yml up -d --build
```

This builds fresh images using your local checkout. The `docker-compose.dev.yml` file mirrors the default compose file but uses `build:` directives instead of pulling pre-built images.

### Mailpit (Email Testing)

The dev compose file includes a [Mailpit](https://github.com/axllent/mailpit) service for testing password reset emails locally:

- **SMTP**: `localhost:1025` (or `mailpit:1025` from within Docker)
- **Web UI**: http://localhost:8025

To enable password reset emails in dev, add these to your `.env`:

```bash
MAIL_SERVER=localhost
MAIL_PORT=1025
MAIL_STARTTLS=False
MAIL_SSL_TLS=False
MAIL_FROM=noreply@localhost
MAIL_USERNAME=
MAIL_PASSWORD=
```

If mail is not configured, a warning is logged at startup and the "Forgot password?" link on the login page will not send emails.

### Build Arguments

When building, you can override these arguments:

| Argument | Description | Default |
|----------|-------------|---------|
| `APP_VERSION` | Application version string | `v0.0.0-dev` |
| `GIT_SHA` | Git commit hash for version display | `unknown` |
| `PUBLIC_DEFAULT_LOCALE` | Default UI language (`en`, `de`, `zh`, `es`, or `fr`) | `en` |

Example:

```bash
export APP_VERSION="v1.0.0"
export GIT_SHA=$(git rev-parse --short HEAD)
export PUBLIC_DEFAULT_LOCALE="en"
docker compose -f docker-compose.dev.yml up -d --build
```

## Local Development — Backend

Requirements:
- Python 3.14+ (latest stable — install via [pyenv](https://github.com/pyenv/pyenv) if not available)
- `uv` package manager, version 0.14 or newer, the workspace `uv.lock` is written by uv 0.14 and an older uv refuses it

Steps:

```bash
uv sync
cd backend
uv run alembic upgrade head
TELEMETRY_DISABLED=true uv run uvicorn app.main:app --reload --port 8000
```

The backend runs on http://localhost:8000 with auto-reload on code changes.

To point a migration at something other than the configured database, pass `uv run alembic -x url=sqlite:////tmp/scratch.db` for a single invocation, or export `ALEMBIC_DATABASE_URL` for a shell or CI job that must send every migration run elsewhere without disturbing `DATABASE_URL`, which the application itself reads. `backend/alembic/env.py` takes them in that order and falls back to the application's own database URL, so the default is unchanged: a plain `uv run alembic upgrade head` still migrates your development library. That fallback is also what the overrides are there to escape, because without a way in that beats the application's configuration, a run that looks like it targets a scratch file migrates whatever that configuration names, and a SQLite database in WAL mode will not tell you, since the main file's mtime stays put when only `alembic_version` changes. The `ALEMBIC_DATABASE_URL` override is consulted by every alembic run in the process, including the one a backup restore performs in process, so treat it as a developer and CI tool and never set it in a deployed server's environment. If it were set there, a restore would stamp and migrate the database the variable names while the application and the restore's own data repair use the configured database, so one database gets stamped and another gets healed.

## Local Development — Frontend

Requirements:
- Node.js 22.17+ (see `frontend/.nvmrc`) — SvelteKit 3 requires it when building the frontend

Steps:

```bash
cd frontend
npm install
npm run dev
```

The Vite dev server runs on http://localhost:5173 and proxies `/api` requests to the backend.

### Version Injection

For production builds, the frontend embeds version information. Set these environment variables before building:

```bash
export APP_VERSION="v1.2.3"
export GIT_SHA="abc1234"
```

The version appears in the UI footer and is used for cache-busting.

## Documentation

The VitePress documentation lives in the `docs/` directory:

```
docs/
├── index.md              # Landing page
├── about.md              # About page
├── guide/                # User-facing guides
│   ├── getting-started.md
│   ├── developer-setup.md
│   ├── configuration.md
│   ├── api-keys.md
│   ├── cli.md
│   └── using-librislog/  # Feature-specific guides
├── api/                  # API documentation
│   ├── index.md
│   └── setup.md
└── public/               # Static assets (screenshots, favicon)
```

### Dev Server

```bash
cd docs
npm install
npm run docs:dev
```

Opens on http://localhost:5174 with hot reload.

### Production Build

```bash
npm run docs:build
```

Output goes to `docs/.vitepress/dist/`.

### Nightly Docs

The CI workflow publishes two doc sets on every push to `develop`:
- **Release docs** at `https://docs.librislog.app/` — built from the latest git tag
- **Nightly docs** at `https://docs.librislog.app/next/` — built from `develop`

The nightly build uses a separate config (`config.nightly.ts`) which sets a different base path and swaps the nav link to point back to the release docs.

## Running Tests

All test suites can also be run via the [developer CLI](cli.md).

### Backend

```bash
cd backend
uv run pytest
# or:  uv run llc test backend
```

A test run never touches your development library: the shared fixtures force `DATABASE_URL` to a throwaway file in the system temp directory before the application is imported, because `app.database` builds its engine from that value at import time, and a tripwire test fails if a run's settings ever resolve back to the declared default. The same fixtures also clear `ALEMBIC_DATABASE_URL`, since it would outrank that forced value in any alembic run the suite performs.

### CLI

```bash
cd cli
uv run pytest
# or:  uv run llc test cli
```

### Frontend (Unit)

```bash
cd frontend
npx vitest run
# or:  uv run llc test frontend
```

### E2E (Playwright)

End-to-end tests run the full stack (backend + frontend) inside Docker containers using `docker-compose.e2e.yml`. A Playwright test-runner container drives the browser against the real services.

```bash
cd frontend
npm run test:e2e
# or:  uv run llc test e2e
```

### All Suites

```bash
uv run llc test all
```

This runs backend, CLI, frontend unit, and E2E tests sequentially and prints a summary.
