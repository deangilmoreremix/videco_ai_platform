/**
 * SSRF guard for every URL the worker fetches on a user's behalf (media
 * downloads, website captures).
 *
 * - http(s) only, no credentials in the URL, allowed ports only;
 * - hostnames like localhost / *.internal are refused outright;
 * - names are resolved and EVERY address must be public: private, loopback,
 *   link-local (incl. cloud metadata 169.254.169.254 / fd00:ec2::254),
 *   CGNAT, multicast, reserved and IPv4-embedding IPv6 forms of those are
 *   refused;
 * - `guardedLookup` does the check inside the socket's DNS lookup, so the
 *   address that is checked is the address that is connected to (no DNS
 *   rebinding window). download.ts and the capture proxy both use it.
 */
import dns from "node:dns";
import net from "node:net";
import { PermanentJobError } from "./jobs";

export class SsrfError extends PermanentJobError {
    constructor(message: string) {
        super(message);
        this.name = "SsrfError";
    }
}

export type SsrfPolicy = {
    allowedPorts: ReadonlySet<number>;
    /** Test hook: addresses allowed despite being private. Empty in production. */
    allowAddresses?: ReadonlySet<string>;
    /** Injected resolver (tests). Defaults to dns.lookup(all). */
    resolve?: (host: string) => Promise<string[]>;
};

export const DEFAULT_PORTS: ReadonlySet<number> = new Set([80, 443, 8080, 8443]);
export const defaultPolicy: SsrfPolicy = { allowedPorts: DEFAULT_PORTS };

/** JSON form for sandboxed tasks (the resolver hook is not carried over). */
export function serializePolicy(p: SsrfPolicy): { allowedPorts: number[]; allowAddresses?: string[] } {
    return {
        allowedPorts: [...p.allowedPorts],
        ...(p.allowAddresses?.size ? { allowAddresses: [...p.allowAddresses] } : {}),
    };
}

// ---------------------------------------------------------------------------
// IP classification
// ---------------------------------------------------------------------------

function v4ToInt(ip: string): number {
    const p = ip.split(".").map(Number);
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

const V4_BLOCKS: Array<[string, number]> = [
    ["0.0.0.0", 8], // "this" network
    ["10.0.0.0", 8], // private
    ["100.64.0.0", 10], // CGNAT
    ["127.0.0.0", 8], // loopback
    ["169.254.0.0", 16], // link-local, cloud metadata
    ["172.16.0.0", 12], // private
    ["192.0.0.0", 24], // IETF protocol assignments
    ["192.0.2.0", 24], // TEST-NET-1
    ["192.88.99.0", 24], // 6to4 relay
    ["192.168.0.0", 16], // private
    ["198.18.0.0", 15], // benchmarking
    ["198.51.100.0", 24], // TEST-NET-2
    ["203.0.113.0", 24], // TEST-NET-3
    ["224.0.0.0", 4], // multicast
    ["240.0.0.0", 4], // reserved + broadcast
];
const V4_RANGES = V4_BLOCKS.map(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { net: (v4ToInt(base) & mask) >>> 0, mask };
});

export function isBlockedIPv4(ip: string): boolean {
    if (net.isIPv4(ip) === false) return true;
    const n = v4ToInt(ip);
    return V4_RANGES.some((r) => ((n & r.mask) >>> 0) === r.net);
}

/** Expand an IPv6 address (incl. embedded dotted IPv4) into 8 16-bit groups. */
export function ipv6Groups(ip: string): number[] | null {
    let s = ip.split("%")[0].toLowerCase();
    if (!net.isIPv6(s)) return null;
    // Embedded IPv4 tail (::ffff:1.2.3.4)
    const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (v4) {
        const n = v4ToInt(v4[1]);
        s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
    }
    const [head, tail] = s.split("::");
    const h = head ? head.split(":") : [];
    const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
    const fill = s.includes("::") ? 8 - h.length - t.length : 0;
    const groups = [...h, ...Array(fill).fill("0"), ...t].map((g) => parseInt(g || "0", 16));
    return groups.length === 8 ? groups : null;
}

const v4FromGroups = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

export function isBlockedIPv6(ip: string): boolean {
    const g = ipv6Groups(ip);
    if (!g) return true;
    const allZeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
    if (g.every((x) => x === 0)) return true; // ::
    if (allZeroTo(7) && g[7] === 1) return true; // ::1
    // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
    if (allZeroTo(5) && (g[5] === 0xffff || g[5] === 0)) {
        return isBlockedIPv4(v4FromGroups(g[6], g[7]));
    }
    // IPv4-translated ::ffff:0:a.b.c.d
    if (allZeroTo(4) && g[4] === 0xffff && g[5] === 0) {
        return isBlockedIPv4(v4FromGroups(g[6], g[7]));
    }
    // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if (g[0] === 0x64 && g[1] === 0xff9b) {
        if (g[2] === 1) return true;
        return isBlockedIPv4(v4FromGroups(g[6], g[7]));
    }
    // 6to4 2002::/16 embeds an IPv4 address in groups 1-2
    if (g[0] === 0x2002) return isBlockedIPv4(v4FromGroups(g[1], g[2]));
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
    if (g[0] === 0x2001 && g[1] < 0x0200) return true; // 2001::/23 IETF special (Teredo etc.)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard 100::/64
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (incl. fd00:ec2::254)
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((g[0] & 0xff00) === 0xff00) return true; // multicast
    return false;
}

export function isBlockedIp(ip: string): boolean {
    const kind = net.isIP(ip.split("%")[0]);
    if (kind === 4) return isBlockedIPv4(ip);
    if (kind === 6) return isBlockedIPv6(ip);
    return true;
}

// ---------------------------------------------------------------------------
// Hostnames + URLs
// ---------------------------------------------------------------------------

const BLOCKED_NAMES = [/^localhost$/i, /\.localhost$/i, /\.local$/i, /\.internal$/i, /\.home\.arpa$/i, /^metadata$/i];

/** URL.hostname keeps IPv6 brackets; strip them and a trailing dot. */
export function bareHost(hostname: string): string {
    return hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function addressAllowed(ip: string, policy: SsrfPolicy): boolean {
    if (policy.allowAddresses?.has(ip)) return true;
    return !isBlockedIp(ip);
}

async function defaultResolve(host: string): Promise<string[]> {
    const res = await dns.promises.lookup(host, { all: true, verbatim: true });
    return res.map((r) => r.address);
}

/** Resolve a host and require every address to be public. Returns the addresses. */
export async function resolvePublic(host: string, policy: SsrfPolicy = defaultPolicy): Promise<string[]> {
    const h = bareHost(host);
    if (!h) throw new SsrfError("Empty host");
    if (net.isIP(h)) {
        if (!addressAllowed(h, policy)) throw new SsrfError(`Blocked address ${h}`);
        return [h];
    }
    if (BLOCKED_NAMES.some((re) => re.test(h))) throw new SsrfError(`Blocked host ${h}`);
    let addrs: string[];
    try {
        addrs = await (policy.resolve ?? defaultResolve)(h);
    } catch {
        throw new SsrfError(`Could not resolve ${h}`);
    }
    if (!addrs.length) throw new SsrfError(`Could not resolve ${h}`);
    const bad = addrs.find((a) => !addressAllowed(a, policy));
    if (bad) throw new SsrfError(`Host ${h} resolves to a blocked address`);
    return addrs;
}

export function portOf(u: URL): number {
    if (u.port) return Number(u.port);
    return u.protocol === "https:" ? 443 : 80;
}

/** Syntactic checks: scheme, credentials, port, blocked names / literal IPs. */
export function checkUrlSyntax(raw: string, policy: SsrfPolicy = defaultPolicy): URL {
    let u: URL;
    try {
        u = new URL(raw);
    } catch {
        throw new SsrfError("Invalid URL");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
        throw new SsrfError(`Scheme ${u.protocol} is not allowed`);
    }
    if (u.username || u.password) throw new SsrfError("Credentials in URLs are not allowed");
    if (!policy.allowedPorts.has(portOf(u))) throw new SsrfError(`Port ${portOf(u)} is not allowed`);
    const h = bareHost(u.hostname);
    if (net.isIP(h) && !addressAllowed(h, policy)) throw new SsrfError(`Blocked address ${h}`);
    if (BLOCKED_NAMES.some((re) => re.test(h))) throw new SsrfError(`Blocked host ${h}`);
    return u;
}

/** Full check: syntax + DNS. Use guardedLookup as well when connecting. */
export async function assertPublicUrl(raw: string, policy: SsrfPolicy = defaultPolicy): Promise<URL> {
    const u = checkUrlSyntax(raw, policy);
    await resolvePublic(u.hostname, policy);
    return u;
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/**
 * A `lookup` for net/http/https that refuses blocked addresses at connect
 * time. Pass it as the `lookup` option (and agent: false) when connecting.
 */
export function guardedLookup(policy: SsrfPolicy = defaultPolicy) {
    return (hostname: string, options: dns.LookupOptions | number | LookupCb, cb?: LookupCb): void => {
        const callback = (typeof options === "function" ? options : cb) as LookupCb;
        const opts = typeof options === "object" && options ? options : {};
        resolvePublic(hostname, policy).then(
            (addrs) => {
                if (opts.all) {
                    callback(null, addrs.map((a) => ({ address: a, family: net.isIP(a) })));
                } else {
                    callback(null, addrs[0], net.isIP(addrs[0]));
                }
            },
            (err: Error) => {
                const e = Object.assign(err, { code: "ESSRF" }) as NodeJS.ErrnoException;
                callback(e, "", 0);
            },
        );
    };
}
