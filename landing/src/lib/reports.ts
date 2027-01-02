import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// Anyone can post a report, so nothing in one is trusted to have the right shape.

export type Fields = Record<string, unknown>;

export interface StoredReport {
  id: string;
  receivedAt: string;
  report: Fields;
}

export const asFields = (v: unknown): Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Fields) : {};
export const asList = (v: unknown): Fields[] => (Array.isArray(v) ? v.map(asFields) : []);
export const asNumbers = (v: unknown): number[] =>
  Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : [];
export const asNumber = (v: unknown): number | null => (typeof v === "number" ? v : null);
export const asText = (v: unknown): string =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "–";

export function median(values: number[]): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? null;
}

/** Newest first. An app sends several reports while it runs, each including the ones before. */
export async function latestReports(limit: number): Promise<StoredReport[]> {
  const dir = process.env.REPORTS_DIR;
  if (!dir) return [];
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith(".jsonl")).sort().reverse();
  const found: StoredReport[] = [];
  const launches = new Set<string>();
  for (const file of files) {
    const lines = (await readFile(path.join(dir, file), "utf8")).split("\n").filter(Boolean).reverse();
    for (const line of lines) {
      try {
        const entry = asFields(JSON.parse(line));
        const launch = asFields(entry.report).launchId;
        if (typeof launch === "string") {
          if (launches.has(launch)) continue;
          launches.add(launch);
        }
        found.push({ id: asText(entry.id), receivedAt: asText(entry.receivedAt), report: asFields(entry.report) });
      } catch {
        // A line cut short by a crash
      }
      if (found.length >= limit) return found;
    }
  }
  return found;
}
