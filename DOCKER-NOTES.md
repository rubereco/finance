# Docker / Windows deployment notes — aimless/finance

## Why we use a named volume for the DB

The aimless/finance app uses SQLite (`better-sqlite3`). The DB file
is `/app/data/finance.db` inside the container.

**Never bind-mount the DB across `S:\` (the Windows host's shared
drive).** Windows drvfs (the 9p share that maps `S:\` into Linux
containers) doesn't support the memory-mapped I/O and POSIX
advisory locks SQLite needs. Result: `SQLITE_READONLY` errors and
a crashlooping container.

**Use a Docker named volume** for the DB. Real ext4 filesystem,
no drvfs, no SQLite issues.

Code bind-mounts are fine — only reads, no SQLite.

## Working docker-compose.yml snippet

```yaml
services:
  openclaw-gateway:
    image: ghcr.io/openclaw/openclaw:latest
    container_name: openclaw
    volumes:
      - ./config:/home/node/.openclaw
      - ./workspace:/home/node/.openclaw/workspace
      # Mount the named volume so the openclaw container can see/edit
      # the same DB the finance app uses
      - finance-data:/home/node/.openclaw/finance-data:rw

  finance:
    build: ./workspace/aimless/finance
    image: aimless/finance:latest
    container_name: aimless-finance
    volumes:
      # Code: bind mount (read fine on drvfs)
      - ./workspace/aimless/finance:/app
      # DB: named volume (ext4, no drvfs)
      - finance-data:/app/data
    environment:
      DB_PATH: /app/data/finance.db
      # ...

volumes:   # MUST be at column 0, sibling of services:
  finance-data:
```

## First-time volume setup (seeding the named volume)

You can't `docker cp` directly into a named volume — Docker only
allows `cp` into a container. The temp-container pattern (`docker run
-v vol:/data -v src:/from:ro alpine sh -c "cp ..."`) is the standard
recipe but it's fragile on Windows + PowerShell.

**Workaround that actually worked:** use the openclaw container as a
relay, since it already mounts the same volume:

```powershell
# 1. Stop the broken finance container
docker compose stop finance
docker compose rm -f finance

# 2. Delete the corrupt 0-byte file (created by failed migrate)
docker exec -u root openclaw rm -f /home/node/.openclaw/finance-data/finance.db

# 3. Copy the workspace DB into the openclaw container's volume mount
docker cp "S:/Programas/OpenClawData/workspace/aimless/finance/data/finance.db" `
          openclaw:/home/node/.openclaw/finance-data/finance.db
docker cp "S:/Programas/OpenClawData/workspace/aimless/finance/data/finance.db-shm" `
          openclaw:/home/node/.openclaw/finance-data/finance.db-shm
docker cp "S:/Programas/OpenClawData/workspace/aimless/finance/data/finance.db-wal" `
          openclaw:/home/node/.openclaw/finance-data/finance.db-wal

# 4. Set permissions (the finance container runs as root, so root-owned is fine,
#    but 666 makes it accessible to the openclaw user too)
docker exec -u root openclaw chmod 666 /home/node/.openclaw/finance-data/finance.db

# 5. Start the finance container
docker compose up -d finance
```

## Debugging tips

- `docker compose config --volumes` — validate the named volume is
  declared correctly. Should print just the volume name, no paths.
- `docker volume ls` — list all named volumes, confirm the name
  (default prefix is the project directory name lowercased, e.g.
  `openclawdata_finance-data`).
- `docker volume inspect openclawdata_finance-data` — see the
  mountpoint on the host VM (something like
  `/var/lib/docker/volumes/openclawdata_finance-data/_data`).
- `docker exec -u root openclaw ls -la /home/node/.openclaw/finance-data/`
  — peek inside the volume from the openclaw container.

## When the user says "the dashboard is stale"

It almost always means one of:
1. **DB write failed** — check `docker compose logs finance` for
   `SQLITE_READONLY` (drvfs issue) or `no such table: ...` (corrupt
   empty volume).
2. **Code didn't reload** — the finance container is running old
   code. Run `docker compose restart finance` (since code is bind-
   mounted, restart picks up the new code).
3. **Browser cache** — hard reload with Ctrl+Shift+R.

## Common errors and fixes

| Error | Cause | Fix |
|---|---|---|
| `SQLITE_READONLY` | DB bind-mounted across S:\ | Move to named volume |
| `no such table: categories` | Empty named volume, migrate failed at start | Seed the volume with a real DB (see above) |
| `volume is in use` on `docker volume rm` | Another container has it mounted | Don't remove — just overwrite files inside |
| `docker: invalid reference format` | Path escaping issue in PowerShell | Use `docker cp` into a running container instead of `docker run -v` |
| `services.volumes additional properties 'X' not allowed` | `volumes:` block indented under `services:` | Move to column 0, sibling of `services:` |
| Dashboard shows old values | Browser cache, or finance container running stale code | Ctrl+Shift+R, then `docker compose restart finance` |
