/**
 * Minimal in-memory stand-in for the parts of supabase-js the worker uses:
 * rpc("videco_claim_job") with the migration's claim semantics, and
 * from(table).select/update(...).eq(...).select()/maybeSingle().
 */
import type { JobRow } from "../src/jobs";

type Row = Record<string, unknown>;

class Query implements PromiseLike<{ data: unknown; error: null | { message: string } }> {
    private filters: Array<[string, unknown]> = [];
    private patch: Row | null = null;
    private single = false;
    constructor(
        private readonly db: FakeSupabase,
        private readonly table: string,
    ) {}
    select(_cols?: string) {
        return this;
    }
    update(patch: Row) {
        this.patch = patch;
        return this;
    }
    eq(col: string, val: unknown) {
        this.filters.push([col, val]);
        return this;
    }
    order() {
        return this;
    }
    limit() {
        return this;
    }
    maybeSingle() {
        this.single = true;
        return this;
    }
    then<A, B>(
        ok?: ((v: { data: unknown; error: null | { message: string } }) => A | PromiseLike<A>) | null,
        bad?: ((e: unknown) => B | PromiseLike<B>) | null,
    ): PromiseLike<A | B> {
        return Promise.resolve(this.exec()).then(ok, bad);
    }
    private exec(): { data: unknown; error: null | { message: string } } {
        if (this.db.failNextUpdate && this.patch) {
            this.db.failNextUpdate = false;
            return { data: null, error: { message: "boom" } };
        }
        const rows = (this.db.tables[this.table] ??= []);
        const hits = rows.filter((r) => this.filters.every(([c, v]) => r[c] === v));
        if (this.patch) {
            for (const r of hits) Object.assign(r, this.patch);
            this.db.updates.push({ table: this.table, patch: this.patch, matched: hits.length });
        }
        if (this.single) return { data: hits[0] ?? null, error: null };
        return { data: hits.map((r) => ({ ...r })), error: null };
    }
}

export class FakeSupabase {
    tables: Record<string, Row[]> = { jobs: [] };
    updates: Array<{ table: string; patch: Row; matched: number }> = [];
    failNextUpdate = false;
    clock = Date.parse("2026-12-01T00:00:00Z");

    from(table: string) {
        return new Query(this, table);
    }

    async rpc(name: string, args: { p_worker: string; p_kinds: string[]; p_stale_minutes?: number }) {
        if (name !== "videco_claim_job") return { data: null, error: { message: "unknown rpc" } };
        const now = this.clock;
        const stale = (args.p_stale_minutes ?? 30) * 60000;
        const jobs = this.tables.jobs as unknown as JobRow[];
        const candidates = jobs
            .filter(
                (j) =>
                    j.provider === "worker" &&
                    args.p_kinds.includes(j.kind as string) &&
                    ((j.status === "queued" && Date.parse(j.run_after ?? "1970-01-01") <= now) ||
                        (j.status === "running" &&
                            j.locked_at !== null &&
                            Date.parse(j.locked_at) < now - stale &&
                            j.attempts < (j.max_attempts ?? 3))),
            )
            .sort((a, b) => Date.parse(a.run_after ?? "") - Date.parse(b.run_after ?? ""));
        const job = candidates[0];
        if (!job) return { data: [], error: null };
        Object.assign(job, {
            status: "running",
            attempts: job.attempts + 1,
            locked_at: new Date(now).toISOString(),
            // Per-claim lease, as in the migration.
            locked_by: `${args.p_worker}:${Math.random().toString(16).slice(2)}`,
        });
        return { data: [{ ...job }], error: null };
    }

    addJob(partial: Partial<JobRow>): JobRow {
        const job: JobRow = {
            id: partial.id ?? `job-${this.tables.jobs.length + 1}`,
            tenant_id: "t1",
            user_id: "11111111-1111-4111-8111-111111111111",
            type: "worker:media_convert",
            provider: "worker",
            kind: "media_convert",
            status: "queued",
            payload: { operation: "image_convert", source_url: "https://example.com/a.png" },
            attempts: 0,
            max_attempts: 3,
            locked_at: null,
            locked_by: null,
            run_after: new Date(this.clock - 1000).toISOString(),
            error: null,
            output: null,
            created_at: new Date(this.clock - 1000).toISOString(),
            ...partial,
        };
        this.tables.jobs.push(job as unknown as Row);
        return job;
    }

    job(id: string): JobRow {
        return this.tables.jobs.find((j) => j.id === id) as unknown as JobRow;
    }
}
