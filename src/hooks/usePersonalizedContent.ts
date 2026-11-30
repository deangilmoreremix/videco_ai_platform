import { useRouter } from "next/router";
import {
    cleanCompany,
    cleanCountry,
    cleanEmail,
    cleanJobTitle,
    cleanName,
    cleanPhone,
} from "src/lib/personalization";

export function usePersonalizedContent() {
    const router = useRouter();
    const MERGE_TAGS = [
        "|FNAME|",
        "|LNAME|",
        "|EMAIL|",
        "|JOB_TITLE|",
        "|COMPANY|",
        "|PHONE|",
        "|COUNTRY|",
    ];

    const MERGE_TAGS_FALLBACK = [
        { tag: "|FNAME|", fallback: "There" },
        { tag: "|LNAME|", fallback: "Friend" },
        { tag: "|EMAIL|", fallback: "" },
        { tag: "|JOB_TITLE|", fallback: "Your profession" },
        { tag: "|COMPANY|", fallback: "Your company" },
        { tag: "|PHONE|", fallback: "" },
        { tag: "|COUNTRY|", fallback: "" },
    ];

    const routerQuery = [
        "fname",
        "lname",
        "email",
        "job_title",
        "company",
        "phone",
        "country",
    ];
    // Query values are untrusted: each must pass its cleaner, or the tag's
    // fallback is used.
    const CLEANERS: Array<(v: unknown) => string | null> = [
        cleanName,
        cleanName,
        cleanEmail,
        cleanJobTitle,
        cleanCompany,
        cleanPhone,
        cleanCountry,
    ];
    const personalizedContent = (title: string) => {
        // Replace every occurrence of each merge tag with the query value, or
        // its fallback. split/join: String.replace with a string pattern only
        // replaces the first match.
        if (typeof title !== "string") return title;
        MERGE_TAGS.forEach((tag, index) => {
            const raw = router.query[routerQuery[index]];
            const value = CLEANERS[index](Array.isArray(raw) ? raw[0] : raw);
            title = title
                .split(tag)
                .join(value ? value : MERGE_TAGS_FALLBACK[index].fallback);
        });

        return title;
    };

    return {
        personalizedContent,
    };
}
