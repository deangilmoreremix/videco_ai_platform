/** m:ss or h:mm:ss for a position in seconds. */
export function formatTime(seconds: number): string {
    const total = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    const pad = (n: number) => String(n).padStart(2, "0");
    const hh = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    const ss = Math.floor(total % 60);
    return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}

/** Spoken form for aria-valuetext, e.g. "1 minute 5 seconds". */
export function spokenTime(seconds: number): string {
    const total = Math.floor(
        Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
    );
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const part = (n: number, unit: string) =>
        `${n} ${unit}${n === 1 ? "" : "s"}`;
    const out: string[] = [];
    if (h) out.push(part(h, "hour"));
    if (m) out.push(part(m, "minute"));
    if (s || !out.length) out.push(part(s, "second"));
    return out.join(" ");
}
