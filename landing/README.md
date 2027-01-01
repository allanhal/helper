This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Homelab deployment (helper.allanpinheiro.com)

This landing page is also served from the homelab via Docker + Cloudflare Tunnel, alongside Vercel.

### Deploy

```bash
pnpm ship        # from the repo root (or: cd landing && ./deploy.sh)
```

This tars up `landing/`, copies it to `~/helper` on the homelab, rebuilds and restarts the `web` container, starts the `tunnel` container (when a token is configured), and waits for the healthcheck.

> **Why the build runs on the homelab, not your Mac:** the homelab is `linux/amd64` and a Mac is `arm64`. Next.js bundles a native image optimizer (`sharp`) whose binary is architecture-specific, so an app compiled on an arm64 Mac will not run on the amd64 homelab. Building inside Docker on the homelab guarantees the correct binary.

### One-time setup

1. **Local env** — copy `landing/.env.example` to `landing/.env` and set `DEPLOY_HOST` (e.g. `allan@192.168.0.118`). It is gitignored.
2. **Cloudflare tunnel** — in the dashboard: Zero Trust → Networks → Tunnels → create a tunnel (e.g. `helper`), add a public hostname `helper.allanpinheiro.com` → HTTP → `http://web:3000`. Copy the token.
3. **Homelab env** — `ssh` to the homelab and add the token to `~/helper/.env`:
   ```bash
   echo 'TUNNEL_TOKEN=<token>' >> ~/helper/.env
   ```
   Re-run `pnpm ship`; it starts the tunnel automatically once the token is present.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
