import path from "node:path";
import type { NextConfig } from "next";

const BLOB_HOST =
  "cmyaveyaccb6d5db.public.blob.vercel-storage.com";

const nextConfig: NextConfig = {
  // Standalone server output for the homelab Docker deployment. Pin the
  // tracing root to this folder so .next/standalone stays flat even though
  // landing/ lives inside the helper repo (which has its own lockfile).
  output: "standalone",
  outputFileTracingRoot: path.resolve(__dirname),

  async rewrites() {
    return [
      {
        source: "/download/:path*",
        destination: `https://${BLOB_HOST}/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/download/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, no-transform",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
