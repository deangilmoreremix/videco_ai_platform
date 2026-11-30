import { renderHook } from "@testing-library/react";
import { usePersonalizedContent } from "src/hooks/usePersonalizedContent";

let query: Record<string, string | string[]> = {};
jest.mock("next/router", () => ({
    useRouter: () => ({ query }),
}));

describe("usePersonalizedContent", () => {
    it("replaces every occurrence of a tag", () => {
        query = { fname: "Alex", company: "Acme" };
        const { result } = renderHook(() => usePersonalizedContent());
        expect(
            result.current.personalizedContent(
                "Hi |FNAME|! |FNAME|, welcome to |COMPANY| (|COMPANY|)",
            ),
        ).toBe("Hi Alex! Alex, welcome to Acme (Acme)");
    });

    it("keeps the existing fallbacks for every occurrence", () => {
        query = {};
        const { result } = renderHook(() => usePersonalizedContent());
        expect(
            result.current.personalizedContent(
                "|FNAME| |FNAME| |LNAME| |COMPANY| |EMAIL|.",
            ),
        ).toBe("There There Friend Your company .");
    });

    it("uses the fallbacks for invalid values", () => {
        query = {
            fname: "<img src=x onerror=alert(1)>",
            lname: "evil.com",
            email: "not-an-email",
            job_title: "CEO\u202e<script>",
            company: "x".repeat(41),
        };
        const { result } = renderHook(() => usePersonalizedContent());
        expect(
            result.current.personalizedContent(
                "|FNAME| |LNAME| [|EMAIL|] |JOB_TITLE| |COMPANY|",
            ),
        ).toBe("There Friend [] Your profession Your company");
    });

    it("keeps valid email and job title values", () => {
        query = { email: "alex@acme.com", job_title: "VP Sales/EMEA" };
        const { result } = renderHook(() => usePersonalizedContent());
        expect(result.current.personalizedContent("|EMAIL| |JOB_TITLE|")).toBe(
            "alex@acme.com VP Sales/EMEA",
        );
    });

    it("passes through empty titles", () => {
        query = {};
        const { result } = renderHook(() => usePersonalizedContent());
        expect(result.current.personalizedContent(undefined)).toBeUndefined();
        expect(result.current.personalizedContent("")).toBe("");
    });
});
