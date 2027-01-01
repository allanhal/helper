# NOTES

## Task: serve the landing page from the homelab (helper.allanpinheiro.com)

### Goal
Deploy `landing/` (Next.js) to the homelab via Docker + Cloudflare Tunnel, modeled on
`allanhal/profile`, and add a `pnpm ship` command. Vercel stays as-is; homelab is additive.

### Decisions
- **Build on the homelab, not the Mac.** The Mac is arm64, the homelab is linux/amd64, and
  Next bundles the architecture-specific native `sharp` image optimizer. A Mac-compiled
  standalone would not load on the homelab (image optimization breaks), so `deploy.sh` ships
  source and the homelab builds it in Docker. If we ever want the Mac to compile, the options
  are a static export served by nginx (arch-agnostic) or a `linux/amd64` image via buildx.
- **Next standalone + Docker** (same pattern as cs2stats), not static nginx — the page uses
  `rewrites`/`headers` and `next/image`.
- Pinned `outputFileTracingRoot` to `landing/` so `.next/standalone` stays flat even though
  landing/ lives inside the helper repo (which has its own lockfile).
- Pinned `packageManager: pnpm@10.33.0` in `landing/package.json` — corepack on node:24-slim
  otherwise defaults to pnpm 12 and fails with `ERR_PNPM_IGNORED_BUILDS` (sharp/unrs-resolver).
- Homelab port **3085** (3080–3084 are taken). Tunnel is a separate compose profile; its token
  lives in `~/helper/.env` on the homelab (never in the repo).
- `DEPLOY_HOST` / `TUNNEL_TOKEN` live in gitignored `.env` files only.

### Done
- `landing/`: Dockerfile, compose.yaml, deploy.sh, .dockerignore, .env.example, standalone
  next.config, pnpm pin, README deployment docs.
- Root: `pnpm ship` script, `.gitignore` (.pnpm-store).
- Committed + pushed; deployed. Site serves on the homelab LAN and the container is healthy.

### Tunnel / public hostname — DONE
- Tunnel created in Zero Trust (ID `432a83a7-0564-440c-b351-23729742b0ab`); token stored in
  `~/helper/.env` on the homelab (never in the repo).
- Public hostname `helper.allanpinheiro.com` → HTTP → `web:3000`. The tunnel container reaches the
  `web` service over the shared Docker network, so no port needs to be exposed.
- The `tunnel` compose service runs the connector on the homelab; `pnpm ship` starts it whenever
  `TUNNEL_TOKEN` is set. Don't also run `cloudflared` as a Windows service — one connector is
  enough (an off-network one can't resolve `web`).
- Verified: `https://helper.allanpinheiro.com/` returns 200 with the correct title.

### Next (optional)
- Static-export + nginx variant so the Mac can build artifacts (see Decisions). NOT required —
  the Docker build on the homelab works. Only revisit if homelab builds ever become a problem.
- Wire `scripts/release.mjs` to also `pnpm ship` the landing page after each release, so the
  homelab copy doesn't drift (today `pnpm release` only updates Vercel).