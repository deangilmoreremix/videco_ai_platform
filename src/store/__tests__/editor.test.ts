import { useEditorStore } from "src/store/editor";

const options = () => useEditorStore.persist.getOptions();

describe("editor store persistence", () => {
    it("never writes meta.id to storage", () => {
        const state = {
            ...useEditorStore.getState(),
            meta: { ...useEditorStore.getState().meta, id: "42", title: "T" },
        };
        const saved = options().partialize(state) as typeof state;
        expect(saved.meta).not.toHaveProperty("id");
        expect(saved.meta.title).toBe("T");
    });

    it("drops meta.id from a store saved before, on rehydrate", async () => {
        localStorage.setItem(
            "editor-storage",
            JSON.stringify({
                state: { meta: { id: "42", title: "Old session" } },
                version: 0,
            }),
        );
        await useEditorStore.persist.rehydrate();
        expect(useEditorStore.getState().meta.title).toBe("Old session");
        expect(useEditorStore.getState().meta.id).toBeUndefined();
    });
});
