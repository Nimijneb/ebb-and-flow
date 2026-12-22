# Ebb and Flow

> **Disclaimer:** this project is 100% vibe coded. There may be security issues that I do not know to look for.

Self-hosted envelope budgeting: **households**, **envelopes**, **Ebb** (money out) and **Flow** (money in), plus optional **scheduled** Ebb/Flow. One container serves the API and the web UI.

## Run with Docker (recommended)

You do **not** need Node.js or a local build. Pull the published image and run it with Compose.

1. Put a `.env` in the same folder as the compose file:

```env
JWT_SECRET=your-long-random-secret-at-least-32-characters
ADMIN_USERNAME=your-admin-username
ADMIN_PASSWORD=your-initial-admin-password
```

2. Use the repo’s [`docker-compose.image.yml`](docker-compose.image.yml) (or copy it from GitHub) and start:

```bash
docker compose -f docker-compose.image.yml pull
docker compose -f docker-compose.image.yml up -d
```

The image is built from `main` and published to **GitHub Container Registry** as:

`ghcr.io/nimijneb/envelope-budget:latest`

(Use your fork’s owner in lowercase if you forked the repo.) Treat it like any other public image: same `docker pull` / `docker compose` workflow as Docker Hub.

3. Open **http://localhost:4000** (or the host/port you mapped).

Sign-in is protected per IP and per account: after 5 wrong passwords for an account from one device, it waits 1 minute and then longer, up to 15 minutes. New passwords must be at least 8 characters and not a common one or contain the username.

There is **no public registration**. The first account is created from `ADMIN_USERNAME` / `ADMIN_PASSWORD` on startup. That admin adds everyone else under **Settings**, and can turn a member's access off (signing them out everywhere, keeping their history) or back on there. After the first start you can remove `ADMIN_PASSWORD` from `.env`: it's only used to create the account. If a household is ever left with no administrator, restarting with `ADMIN_USERNAME` set restores admin to that account.

> **Networking:** the compose files publish port `4000` on `127.0.0.1` only, so the app is reachable from the machine running Docker. To use it from your phone or other computers, either put a reverse proxy with TLS in front of it (recommended; then set `TRUST_PROXY=1`) or set `BIND_ADDRESS=0.0.0.0` in `.env` for plain HTTP on your home network. Don't forward the port on your router without TLS: passwords and sign-in tokens would cross the internet unencrypted.

> **Sessions:** each device stays signed in for 30 days after its last use. Signing in on a new device leaves the others signed in, and **Sign out** ends only the device you're on. **Settings → Sign out everywhere** ends every session for your account, and changing or resetting a password does the same. The long-lived sign-in token is kept in an httpOnly cookie that page scripts can't read.

### Optional environment

| Variable | Notes |
|----------|--------|
| `JWT_SECRET` | Required; use a long random string |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | Required for the first admin (password ≥ 8 characters) |
| `PORT` | Default `4000` |
| `DATABASE_PATH` | SQLite path (default in container: `/data/envelopes.db` with the sample compose) |
| `CORS_ORIGIN` | Only if the browser loads the UI from a different origin than the API |
| `TRUST_PROXY` | Number of reverse proxies in front of the app (usually `1`), so sign-in limits see real visitor IPs. Leave unset without a proxy |
| `BACKUP_DIR` / `BACKUP_KEEP` | Nightly database copies after 3 AM local time (compose default `/data/backups`, 14 kept). Set `BACKUP_DIR` empty to turn off |
| `TZ` | Time zone that scheduled Ebb/Flow run in, e.g. `America/Denver` (default `UTC` in Docker) |
| `BIND_ADDRESS` | Compose only: `127.0.0.1` (default) or `0.0.0.0` for access from other devices |
| `ALLOW_OPEN_REGISTRATION` | `true` = allow open signup (**dev only**; leave unset in production) |

## Backups and your data

- **Nightly copies:** with the compose files, a consistent copy of the database is written to `/data/backups` inside the volume every night (`envelopes-YYYY-MM-DD.db`, 14 kept). They live on the same disk as the app, so also copy that folder somewhere else, for example with your NAS or Unraid backup tool.
- **Folder owner:** the container always runs as user ID `101`, group ID `102`. If you mount a host folder at `/data` (for example on Unraid), make it owned by that user (`chown -R 101:102 /path/to/folder`).
- **Restoring:** stop the container, replace `/data/envelopes.db` with a backup copy (and delete any `envelopes.db-wal` and `envelopes.db-shm` next to it), then start it again.
- **Don't copy `envelopes.db` by hand while the app runs:** recent changes can still be in the `-wal` file, so the copy may be missing them.
- **Spreadsheet export:** **Settings → Your data → Download transactions (CSV)** gives every transaction in the envelopes you can see.

## Development

If you are working on the code: clone the repo, `npm install`, copy `.env` at the repo root, then `npm run dev` (Vite + API). Production build: `npm run build` then `npm run start` from the repo root.

## License

MIT (project scaffold; adjust as you like).
