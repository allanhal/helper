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

### Next (manual — needs the Cloudflare dashboard)
1. Zero Trust → Networks → Tunnels → create tunnel `helper`; add public hostname
   `helper.allanpinheiro.com` → HTTP → `http://web:3000`. Copy the token.
2. On the homelab: add `TUNNEL_TOKEN=<token>` to `~/helper/.env`.
3. Re-run `pnpm ship` — it starts the tunnel automatically once the token is present.