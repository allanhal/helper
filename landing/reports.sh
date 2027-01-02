#!/usr/bin/env bash
set -euo pipefail

# Shows diagnostics reports stored on the homelab, newest last.
#   ./reports.sh        summary of the last 20
#   ./reports.sh <id>   one full report
cd "$(dirname "$0")"
host="${DEPLOY_HOST:-$(sed -n 's/^DEPLOY_HOST=//p' .env 2>/dev/null | tail -1)}"
ssh -o BatchMode=yes "${host:-server}" 'cd ~/helper && docker compose exec -T web sh -c "cat /data/reports/*.jsonl 2>/dev/null || true"' |
  node -e '
    const id = process.argv[1]
    const all = require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    if (id) { console.log(JSON.stringify(all.find((r) => r.id === id) ?? "not found", null, 2)); process.exit() }
    const median = (v) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)] ?? "-"
    for (const { id, receivedAt, report: r } of all.slice(-20)) {
      const p = Array.isArray(r.phrases) ? r.phrases : []
      const s = Array.isArray(r.samples) ? r.samples : []
      const heat = ["critical", "serious", "fair", "nominal"].find((h) => s.some((x) => x.heat === h)) ?? "?"
      const most = (f) => Math.max(0, ...s.map((x) => f(x) ?? 0))
      console.log([id, receivedAt.slice(0, 16), "v" + r.app?.version, r.system?.model, r.system?.chip, Math.round(r.system?.ramMb / 1024) + "GB", "macOS " + r.system?.os,
        "phrases " + p.length, "median " + median(p.map((x) => x.ms)) + "ms",
        "max wait " + Math.max(0, ...p.map((x) => x.waitedMs ?? 0)) + "ms",
        "heat " + heat, "min available " + (s.length ? Math.min(...s.map((x) => x.memoryAvailableMb)) : "?") + "MB",
        "max swap " + most((x) => x.swapUsedMb) + "MB", "engine " + most((x) => x.engine?.mb) + "MB",
        "ollama " + most((x) => x.ollama?.mb) + "MB", s.some((x) => x.lowPowerMode) ? "LOW POWER MODE" : "normal power",
        "errors " + (r.events ?? []).filter((e) => e.level === "error").length].join(" | "))
    }
    if (!all.length) console.log("No reports yet")
  ' "${1:-}"
