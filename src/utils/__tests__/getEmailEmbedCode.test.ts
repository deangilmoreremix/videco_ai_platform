import {
    getEmailEmbedCode,
    getEmailEmbedCodeForSimpleVideos,
} from "src/utils/getEmailEmbedCode";

const hostile = `https://x.test/a.png?q="onerror="alert(1)'<b>`;

describe.each([
    ["getEmailEmbedCode", getEmailEmbedCode],
    ["getEmailEmbedCodeForSimpleVideos", getEmailEmbedCodeForSimpleVideos],
])("%s preview URL", (_, generate) => {
    it.each(["html", "hubspot"])(
        "can't break out of the attribute (%s)",
        (provider) => {
            const code = generate("https://v.test/v", hostile, provider);
            expect(code).not.toContain('"onerror=');
            expect(code).not.toContain("<b>");
            expect(code).toContain(
                "https://x.test/a.png?q=&quot;onerror=&quot;alert(1)&#39;&lt;b&gt;",
            );
        },
    );

    it("keeps a normal URL as it is", () => {
        const url = "https://x.test/thumb.png";
        expect(generate("https://v.test/v", url, "html")).toContain(
            `poster="${url}"`,
        );
    });
});
