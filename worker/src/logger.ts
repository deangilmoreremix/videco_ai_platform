/**
 * Structured JSON-lines logger. Every value goes through redact(): keys
 * that look like secrets are masked and URL query strings (signed URLs
 * carry tokens) are dropped, so logs never contain credentials.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Record<string, unknown>;

export interface Logger {
    debug(msg: string, fields?: LogFields): void;
    info(msg: string, fields?: LogFields): void;
    warn(msg: string, fields?: LogFields): void;
    error(msg: string, fields?: LogFields): void;
    child(fields: LogFields): Logger;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /(key|token|secret|password|passwd|authorization|cookie|jwt|credential)/i;
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>]+/g;

function scrubString(s: string): string {
    return s
        .replace(JWT_RE, "[redacted-jwt]")
        .replace(URL_RE, (u) => {
            const q = u.search(/[?#]/);
            return q === -1 ? u : `${u.slice(0, q)}?[redacted]`;
        });
}

export function redact(value: unknown, depth = 0): unknown {
    if (depth > 6) return "[depth]";
    if (typeof value === "string") return scrubString(value);
    if (value instanceof Error) {
        return { name: value.name, message: scrubString(value.message) };
    }
    if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) {
            out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
        }
        return out;
    }
    return value;
}

export function createLogger(
    base: LogFields = {},
    opts: { level?: LogLevel; write?: (line: string) => void } = {},
): Logger {
    const min = LEVELS[opts.level ?? ((process.env.LOG_LEVEL as LogLevel) || "info")] ?? 20;
    const write = opts.write ?? ((line: string) => process.stdout.write(line + "\n"));
    const log = (level: LogLevel, msg: string, fields?: LogFields) => {
        if (LEVELS[level] < min) return;
        const entry = {
            ts: new Date().toISOString(),
            level,
            msg: scrubString(msg),
            ...(redact({ ...base, ...fields }) as LogFields),
        };
        try {
            write(JSON.stringify(entry));
        } catch {
            write(JSON.stringify({ ts: entry.ts, level, msg: entry.msg, note: "unserializable fields" }));
        }
    };
    return {
        debug: (m, f) => log("debug", m, f),
        info: (m, f) => log("info", m, f),
        warn: (m, f) => log("warn", m, f),
        error: (m, f) => log("error", m, f),
        child: (fields) => createLogger({ ...base, ...fields }, opts),
    };
}

export const silentLogger: Logger = {
    debug() {},
    info() {},
    warn() {},
    error() {},
    child() {
        return silentLogger;
    },
};
