import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { isLoggedIn, SESSION_COOKIE } from "@/lib/admin";
import {
  asFields, asList, asNumber, asNumbers, asText, latestReports, median, type Fields, type StoredReport,
} from "@/lib/reports";
import { signIn, signOut } from "./actions";

export const metadata: Metadata = { title: "Reports", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  wrong: "Wrong password.",
  locked: "Too many wrong tries. Wait an hour.",
  off: "ADMIN_PASSWORD is not set on the server.",
};
const HEAT = ["nominal", "fair", "serious", "critical"];

const gb = (mb: unknown) => (typeof mb === "number" ? `${(mb / 1024).toFixed(1)} GB` : "–");
const secs = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(2)} s`);
const clock = (ms: unknown) =>
  typeof ms === "number" ? `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}` : "–";
const numbers = (rows: Fields[], key: string) => asNumbers(rows.map((r) => r[key]));

function Table({ title, head, rows }: { title: string; head: string[]; rows: string[][] }) {
  if (rows.length === 0) return null;
  return (
    <section>
      <h3 className="text-sm font-semibold mb-2">{title}</h3>
      <div className="max-h-80 overflow-auto rounded-lg border border-white/10">
        <table className="w-full text-xs tabular-nums whitespace-nowrap">
          <thead className="sticky top-0 bg-neutral-900 text-left text-neutral-400">
            <tr>{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className="border-t border-white/5">
                {row.map((cell, j) => <td key={j} className="px-3 py-1.5">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Fact({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-neutral-400">{label}</dt>
      <dd className={`text-sm tabular-nums ${bad ? "text-red-400 font-semibold" : ""}`}>{value}</dd>
    </div>
  );
}

function Report({ id, receivedAt, report, open }: StoredReport & { open: boolean }) {
  const system = asFields(report.system);
  const app = asFields(report.app);
  const phrases = asList(report.phrases);
  const samples = asList(report.samples);
  const events = asList(report.events);
  const logs = asList(report.logs);
  const live = median(asNumbers(report.draftMs));
  const speed = median(numbers(phrases, "ms"));
  const waited = numbers(phrases, "waitedMs");
  const available = numbers(samples, "memoryAvailableMb");
  const heat = HEAT[Math.max(-1, ...samples.map((s) => HEAT.indexOf(asText(s.heat))))] ?? "–";
  const errors = events.filter((e) => e.level === "error").length;
  const lowPower = samples.some((s) => s.lowPowerMode === true);
  const minAvailable = available.length ? Math.min(...available) : null;

  return (
    <details open={open} className="rounded-xl border border-white/10 bg-white/[0.03]">
      <summary className="cursor-pointer px-4 py-3 text-sm flex flex-wrap gap-x-4 gap-y-1">
        <span className="font-semibold">{asText(system.chip)} · {asText(system.model)}</span>
        <span className="text-neutral-400">{receivedAt.slice(0, 16).replace("T", " ")} UTC</span>
        <span className="text-neutral-400">v{asText(app.version)}</span>
        <span>Live update {secs(live)}</span>
        <span>Phrase {secs(speed)}</span>
        {errors > 0 && <span className="text-red-400">{errors} errors</span>}
        <span className="text-neutral-500 font-mono">{id}</span>
      </summary>
      <div className="px-4 pb-5 flex flex-col gap-5">
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <Fact label="Live update (median)" value={secs(live)} bad={(live ?? 0) > 1500} />
          <Fact label="Phrase (median)" value={secs(speed)} bad={(speed ?? 0) > 2000} />
          <Fact label="Longest wait" value={secs(waited.length ? Math.max(...waited) : null)} bad={Math.max(0, ...waited) > 2000} />
          <Fact label="Hottest" value={heat} bad={heat === "serious" || heat === "critical"} />
          <Fact label="RAM" value={gb(system.ramMb)} />
          <Fact label="Lowest available memory" value={gb(minAvailable)} bad={minAvailable !== null && minAvailable < 1024} />
          <Fact label="Low Power Mode" value={lowPower ? "On" : "Off"} bad={lowPower} />
          <Fact label="Free disk" value={asNumber(system.diskFreeGb) === null ? "–" : `${asText(system.diskFreeGb)} GB`} />
          <Fact label="CPU cores" value={`${asText(system.performanceCores)} fast + ${asText(system.efficiencyCores)} efficient`} />
          <Fact label="GPU cores" value={asText(system.gpuCores)} />
          <Fact label="System" value={`${asText(system.platform)} ${asText(system.os)}`} />
        </dl>
        <Table
          title="Speed per phrase"
          head={["At", "Who", "Audio", "Waited", "Took", "Engine", "Language", "Text"]}
          rows={phrases.map((p) => [
            clock(p.atMs), asText(p.source), `${asText(p.seconds)} s`, secs(asNumber(p.waitedMs)),
            secs(asNumber(p.ms)), asText(p.engine), asText(p.language), p.empty === true ? "empty" : "yes",
          ])}
        />
        <Table
          title="Memory, heat and power"
          head={["At", "Used", "Available", "Pressure", "Swap", "App", "Speech engine", "Live text", "Assistant", "Ollama", "CPU app/engine/live/assistant/Ollama", "Load", "Heat", "Battery", "Low Power"]}
          rows={samples.map((s) => {
            const engine = asFields(s.engine);
            const ollama = asFields(s.ollama);
            const live = asFields(s.liveText);
            const assistant = asFields(s.assistant);
            return [
              clock(s.atMs), gb(s.memoryUsedMb), gb(s.memoryAvailableMb), asText(s.memoryPressure), gb(s.swapUsedMb),
              gb(s.appMb), gb(engine.mb), gb(live.mb), gb(assistant.mb), gb(ollama.mb),
              `${asText(s.appCpu)}% / ${asText(engine.cpu)}% / ${asText(live.cpu)}% / ${asText(assistant.cpu)}% / ${asText(ollama.cpu)}%`,
              asText(s.load), asText(s.heat), asText(s.onBattery), asText(s.lowPowerMode),
            ];
          })}
        />
        <Table
          title="Events"
          head={["At", "Level", "Event", "Detail"]}
          rows={events.map((e) => [clock(e.atMs), asText(e.level), asText(e.name), asText(e.detail)])}
        />
        <Table
          title="Logs"
          head={["At", "Level", "Message", "Data"]}
          rows={logs.map((l) => [clock(l.atMs), asText(l.level), asText(l.message), l.data ? JSON.stringify(l.data) : ""])}
        />
      </div>
    </details>
  );
}

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  // Cloudflare also answers on plain http, where the password would be readable on the way
  const head = await headers();
  if (head.get("cf-visitor")?.includes('"http"')) redirect(`https://${head.get("host")}/admin`);

  if (!isLoggedIn((await cookies()).get(SESSION_COOKIE)?.value)) {
    const { error } = await searchParams;
    return (
      <main className="min-h-screen flex items-center justify-center p-6">
        <form action={signIn} className="w-full max-w-xs flex flex-col gap-3">
          <h1 className="text-xl font-semibold">Reports</h1>
          <label htmlFor="password" className="text-sm text-neutral-400">Password</label>
          <input
            id="password" name="password" type="password" autoComplete="current-password" required autoFocus
            className="rounded-lg bg-white/5 border border-white/15 px-3 py-2"
          />
          {typeof error === "string" && ERRORS[error] && <p role="alert" className="text-sm text-red-400">{ERRORS[error]}</p>}
          <button className="rounded-lg bg-accent hover:bg-accent-hover text-black font-medium px-3 py-2">Open</button>
        </form>
      </main>
    );
  }

  const reports = await latestReports(50);
  return (
    <main className="max-w-6xl mx-auto p-6 flex flex-col gap-3">
      <header className="flex items-center justify-between mb-3">
        <h1 className="text-xl font-semibold">Reports <span className="text-neutral-500">{reports.length}</span></h1>
        <form action={signOut}><button className="text-sm text-neutral-400 hover:text-white">Log out</button></form>
      </header>
      {reports.length === 0 && <p className="text-neutral-400">No reports yet.</p>}
      {reports.map((r, i) => <Report key={`${r.id}-${i}`} {...r} open={i === 0} />)}
    </main>
  );
}
