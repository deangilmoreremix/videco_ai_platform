/**
 * A local forward proxy that Chromium is forced through for website
 * captures. It resolves every destination itself, refuses blocked
 * addresses and connects to the exact address it checked, so neither the
 * page, its subresources, redirects nor DNS rebinding can reach private,
 * loopback, link-local or metadata addresses. It also enforces a total byte
 * budget for the capture.
 */
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { checkUrlSyntax, resolvePublic, type SsrfPolicy } from "../ssrf";

export type GuardProxy = {
    url: string;
    bytes(): number;
    exceeded(): boolean;
    blocked(): string[];
    close(): Promise<void>;
};

export async function startGuardProxy(policy: SsrfPolicy, maxBytes: number): Promise<GuardProxy> {
    let total = 0;
    let over = false;
    const blocked: string[] = [];
    const sockets = new Set<net.Socket | Duplex>();
    const track = <T extends net.Socket | Duplex>(s: T): T => {
        sockets.add(s);
        s.on("close", () => sockets.delete(s));
        return s;
    };
    const count = (n: number) => {
        total += n;
        if (total > maxBytes && !over) {
            over = true;
            for (const s of sockets) s.destroy();
        }
    };
    const block = (what: string) => {
        if (blocked.length < 100) blocked.push(what);
    };

    const server = http.createServer(async (req, res) => {
        // Plain-HTTP proxy requests carry an absolute URI.
        let target: URL;
        try {
            target = checkUrlSyntax(req.url || "", policy);
            if (target.protocol !== "http:") throw new Error("https must use CONNECT");
        } catch {
            block(req.url || "?");
            res.writeHead(403).end();
            return;
        }
        let address: string;
        try {
            [address] = await resolvePublic(target.hostname, policy);
        } catch {
            block(target.host);
            res.writeHead(403).end();
            return;
        }
        if (over) {
            res.writeHead(413).end();
            return;
        }
        const headers = { ...req.headers };
        delete headers["proxy-connection"];
        delete headers["proxy-authorization"];
        const upstream = http.request(
            {
                host: address,
                port: Number(target.port) || 80,
                method: req.method,
                path: `${target.pathname}${target.search}`,
                headers: { ...headers, host: target.host },
                agent: false,
                timeout: 15000,
            },
            (up) => {
                res.writeHead(up.statusCode || 502, up.headers);
                up.on("data", (c: Buffer) => count(c.length));
                up.pipe(res);
            },
        );
        upstream.on("timeout", () => upstream.destroy());
        upstream.on("error", () => {
            if (!res.headersSent) res.writeHead(502);
            res.end();
        });
        req.pipe(upstream);
    });

    server.on("connect", async (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
        track(client);
        client.on("error", () => client.destroy());
        const [host, portRaw] = splitHostPort(req.url || "");
        const port = Number(portRaw);
        if (!host || !policy.allowedPorts.has(port) || over) {
            block(req.url || "?");
            client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
            return;
        }
        let address: string;
        try {
            [address] = await resolvePublic(host, policy);
        } catch {
            block(`${host}:${port}`);
            client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
            return;
        }
        const upstream = track(net.connect({ host: address, port }));
        upstream.setTimeout(15000, () => upstream.destroy());
        upstream.on("connect", () => {
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            if (head.length) upstream.write(head);
            upstream.on("data", (c: Buffer) => count(c.length));
            upstream.pipe(client);
            client.pipe(upstream);
        });
        upstream.on("error", () => client.destroy());
        client.on("close", () => upstream.destroy());
    });
    server.on("connection", (s) => track(s));

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = server.address() as { port: number };
    return {
        url: `http://127.0.0.1:${port}`,
        bytes: () => total,
        exceeded: () => over,
        blocked: () => [...blocked],
        close: () =>
            new Promise<void>((resolve) => {
                for (const s of sockets) s.destroy();
                server.close(() => resolve());
            }),
    };
}

/** "host:port" or "[v6]:port". */
export function splitHostPort(authority: string): [string, string] {
    const m = authority.match(/^\[([^\]]+)\]:(\d+)$/) || authority.match(/^([^:]+):(\d+)$/);
    return m ? [m[1], m[2]] : ["", ""];
}
