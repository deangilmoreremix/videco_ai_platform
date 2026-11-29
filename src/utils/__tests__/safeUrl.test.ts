/**
 * @jest-environment node
 */
import { safeHttpUrl } from "src/utils/safeUrl";

describe("safeHttpUrl", () => {
    it("allows http and https links", () => {
        expect(safeHttpUrl("https://example.com/a?b=1")).toBe(
            "https://example.com/a?b=1",
        );
        expect(safeHttpUrl("http://example.com")).toBe("http://example.com/");
    });

    it("blocks script and other schemes", () => {
        expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
        expect(safeHttpUrl(" JavaScript:alert(1)")).toBeUndefined();
        expect(
            safeHttpUrl("data:text/html,<script>x</script>"),
        ).toBeUndefined();
        expect(safeHttpUrl("vbscript:msgbox")).toBeUndefined();
    });

    it("rejects relative and empty values, using the fallback", () => {
        expect(safeHttpUrl("/relative", "https://videco.io")).toBe(
            "https://videco.io",
        );
        expect(safeHttpUrl("", "https://videco.io")).toBe("https://videco.io");
        expect(safeHttpUrl(undefined)).toBeUndefined();
        expect(safeHttpUrl(42)).toBeUndefined();
    });
});
