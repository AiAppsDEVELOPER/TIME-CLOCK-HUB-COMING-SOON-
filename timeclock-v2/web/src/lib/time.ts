/** Time helpers for the screens. All times shown in the company's time zone. */

export function fmtTime(ms: number | null | undefined, tz: string): string {
  if (ms == null) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(ms);
}

export function fmtDate(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(ms);
}

export function fmtDateTime(ms: number | null | undefined, tz: string): string {
  if (ms == null) return "—";
  return `${fmtDate(ms, tz)} ${fmtTime(ms, tz)}`;
}

export function hours(ms: number): string {
  const h = Math.floor(ms / 3600e3);
  const m = Math.floor((ms % 3600e3) / 60e3);
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

function parts(ms: number, tz: string) {
  const o: Record<string, string> = {};
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
  });
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
  return o;
}

function offsetAt(ms: number, tz: string) {
  const p = parts(ms, tz);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

/** "YYYY-MM-DDTHH:MM" typed in the company's zone → UTC ms. */
export function localInputToMs(v: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let ms = guess - offsetAt(guess, tz);
  const again = guess - offsetAt(ms, tz);
  if (again !== ms) ms = again;
  return ms;
}

/** UTC ms → "YYYY-MM-DDTHH:MM" in the company's zone (for datetime-local inputs). */
export function msToLocalInput(ms: number, tz: string): string {
  const p = parts(ms, tz);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export function localDate(ms: number, tz: string): string {
  const p = parts(ms, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(s: string, n: number): string {
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Monday of the pay week that contains this instant. */
export function weekStart(ms: number, tz: string): string {
  const today = localDate(ms, tz);
  const [y, m, d] = today.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(today, -((wd + 6) % 7));
}

export function dayStartMs(date: string, tz: string): number {
  return localInputToMs(`${date}T00:00`, tz);
}
