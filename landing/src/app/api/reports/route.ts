import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";

// Receives diagnostics that Meeting Helper users choose to send: timings and errors, never
// audio or transcripts. Read them at /admin (password) or with reports.sh.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const MAX_PER_HOUR = 120;
const HOUR = 3_600_000;

// Addresses are only held here, in memory, to limit abuse. They are never stored.
const recent = new Map<string, number[]>();

function isRateLimited(address: string): boolean {
  const now = Date.now();
  for (const [key, times] of recent) {
    if (now - times[times.length - 1] > HOUR) recent.delete(key);
  }
  const times = (recent.get(address) ?? []).filter((t) => now - t < HOUR);
  if (times.length >= MAX_PER_HOUR) return true;
  recent.set(address, [...times, now]);
  return false;
}

async function readLimited(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

async function totalSize(dir: string): Promise<number> {
  const sizes = await Promise.all((await readdir(dir)).map(async (f) => (await stat(path.join(dir, f))).size));
  return sizes.reduce((sum, size) => sum + size, 0);
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request) {
  // Only the homelab has storage; the Vercel copy of this site does not take reports
  const dir = process.env.REPORTS_DIR;
  if (!dir) return fail(503, "Reports are not accepted here");

  const address = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (isRateLimited(address)) return fail(429, "Too many reports");

  const body = await readLimited(request);
  if (body === null) return fail(413, "Report too large");
  let report: unknown;
  try {
    report = JSON.parse(body);
  } catch {
    return fail(400, "Invalid JSON");
  }
  if (typeof report !== "object" || report === null || (report as { schema?: unknown }).schema !== 1) {
    return fail(400, "Unknown report format");
  }

  await mkdir(dir, { recursive: true });
  if ((await totalSize(dir)) > MAX_TOTAL_BYTES) return fail(507, "Report storage is full");

  const id = randomUUID().slice(0, 8);
  const receivedAt = new Date().toISOString();
  await appendFile(
    path.join(dir, `${receivedAt.slice(0, 10)}.jsonl`),
    JSON.stringify({ id, receivedAt, report }) + "\n",
  );
  return Response.json({ id }, { status: 201 });
}
