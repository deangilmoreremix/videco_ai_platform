/**
 * Viewer personalization from the share link (?fname=…&lname=…&company=…).
 * Values are untrusted: only plain names pass, and they are only ever
 * rendered as React text (never as HTML).
 */
import type { Personalization } from "./playbackTypes";

export type { Personalization };

export const MAX_NAME_LENGTH = 30;
export const MAX_COMPANY_LENGTH = 40;
export const MAX_FILLED_LENGTH = 80;

// Built at runtime: the TS target (es5) rejects the u flag in literals.
// Letters, combining marks, spaces and ' - . (plus the typographic ’).
const NAME_RE = new RegExp("^[\\p{L}\\p{M} '’.\\-]+$", "u");
// Company names may also have digits, & and commas ("AT&T", "3M, Inc.").
const COMPANY_RE = new RegExp("^[\\p{L}\\p{M}\\p{Nd} '’.,&\\-]+$", "u");
// Job titles: letters, digits, spaces and & , . - / ("VP Sales/Marketing").
const JOB_TITLE_RE = new RegExp("^[\\p{L}\\p{M}\\p{Nd} &,.\\-/]+$", "u");
// Must contain at least one letter, so "..." or "--" is not a name.
const HAS_LETTER = new RegExp("\\p{L}", "u");
const LETTER = new RegExp("^\\p{L}$", "u");
const MARK = new RegExp("^\\p{M}$", "u");
// A basic address shape; no quotes, spaces or markup.
const EMAIL_RE =
    /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export const MAX_EMAIL_LENGTH = 80;
export const MAX_JOB_TITLE_LENGTH = 40;
/** Combining marks allowed on one base character (rejects "Zalgo" text). */
export const MAX_MARKS_PER_CHAR = 2;

/** No more than MAX_MARKS_PER_CHAR combining marks in a row. */
function marksOk(chars: string[]): boolean {
    let run = 0;
    for (const c of chars) {
        run = MARK.test(c) ? run + 1 : 0;
        if (run > MAX_MARKS_PER_CHAR) return false;
    }
    return true;
}

/**
 * "." only right after a letter, and only to end a word ("Jr.", "Dr. Zoë")
 * or after a single-letter initial ("J.R."), so "evil.com" is not a name.
 */
function dotsOk(chars: string[]): boolean {
    for (let i = 0; i < chars.length; i++) {
        if (chars[i] !== ".") continue;
        // Letters (with their marks) in the word before the dot.
        let letters = 0;
        let j = i - 1;
        while (j >= 0 && (LETTER.test(chars[j]) || MARK.test(chars[j]))) {
            if (LETTER.test(chars[j])) letters++;
            j--;
        }
        if (letters === 0) return false;
        const next = chars[i + 1];
        const endsWord = next === undefined || next === " " || next === "-";
        if (!endsWord && letters !== 1) return false;
    }
    return true;
}

function clean(
    v: unknown,
    re: RegExp,
    max: number,
    opts: { dots?: boolean } = {},
): string | null {
    if (typeof v !== "string") return null;
    // Collapse ordinary whitespace only; tabs/newlines etc. are rejected
    // by the pattern below.
    const s = v.normalize("NFC").replace(/ +/g, " ").trim();
    if (s.length < 1 || s.length > max) return null;
    if (!re.test(s) || !HAS_LETTER.test(s)) return null;
    const chars = Array.from(s);
    if (!marksOk(chars)) return null;
    if (opts.dots && !dotsOk(chars)) return null;
    return s;
}

/** A plain personal name (1–30 chars), or null. */
export function cleanName(v: unknown): string | null {
    return clean(v, NAME_RE, MAX_NAME_LENGTH, { dots: true });
}

/** A plain company name (1–40 chars, digits & and , allowed), or null. */
export function cleanCompany(v: unknown): string | null {
    return clean(v, COMPANY_RE, MAX_COMPANY_LENGTH);
}

/** A basic email address (≤ 80 chars), or null. */
export function cleanEmail(v: unknown): string | null {
    if (typeof v !== "string") return null;
    const s = v.trim();
    if (!s || s.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(s)) return null;
    return s;
}

/** A job title (letters, digits, spaces, & , . - /; ≤ 40 chars), or null. */
export function cleanJobTitle(v: unknown): string | null {
    return clean(v, JOB_TITLE_RE, MAX_JOB_TITLE_LENGTH);
}

/** A phone number (digits, spaces, ( ) . -, one optional leading +; 3–25 chars), or null. */
export function cleanPhone(v: unknown): string | null {
    if (typeof v !== "string") return null;
    const s = v.trim();
    return /^\+?[0-9 ().-]{2,24}$/.test(s) && s.length >= 3 && /\d/.test(s)
        ? s
        : null;
}

/** A country name (same characters as a name, ≤ 56 chars), or null. */
export function cleanCountry(v: unknown): string | null {
    return clean(v, NAME_RE, 56, { dots: true });
}

function first(v: unknown): unknown {
    return Array.isArray(v) ? v[0] : v;
}

/** Clean fname / lname / company (e.g. from router.query); bad values are dropped. */
export function cleanPersonalization(
    raw: Record<string, unknown>,
): Personalization {
    const out: Personalization = {};
    if (!raw || typeof raw !== "object") return out;
    const fname = cleanName(first(raw.fname));
    const lname = cleanName(first(raw.lname));
    const company = cleanCompany(first(raw.company));
    if (fname) out.fname = fname;
    if (lname) out.lname = lname;
    if (company) out.company = company;
    return out;
}

/**
 * Fill |FNAME| |LNAME| |COMPANY| (every occurrence). A missing first name
 * becomes `fallbackName`; other missing values become empty. Values are
 * re-cleaned here, so callers may pass raw data. Output is plain text,
 * at most 80 characters.
 */
export function fillTemplate(
    template: string,
    p: Personalization,
    fallbackName = "there",
): string {
    if (typeof template !== "string") return "";
    const values: Record<string, string> = {
        FNAME: cleanName(p?.fname) ?? cleanName(fallbackName) ?? "",
        LNAME: cleanName(p?.lname) ?? "",
        COMPANY: cleanCompany(p?.company) ?? "",
    };
    const filled = template.replace(
        /\|(FNAME|LNAME|COMPANY)\|/g,
        (_m, tag: string) => values[tag],
    );
    return filled
        .replace(/ {2,}/g, " ")
        .replace(/ +([,.!?])/g, "$1")
        .trim()
        .slice(0, MAX_FILLED_LENGTH)
        .trim();
}
