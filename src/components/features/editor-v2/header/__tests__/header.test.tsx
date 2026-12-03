import React from "react";
import { act, render } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

const mockUpdate = jest.fn();
jest.mock("src/services", () => {
    const chain = {
        eq: () => chain,
        select: () => chain,
        then: (resolve: (r: unknown) => unknown) =>
            Promise.resolve({ data: [], error: null }).then(resolve),
    };
    return {
        supabase: {
            from: () => ({
                update: (values: unknown) => {
                    mockUpdate(values);
                    return chain;
                },
            }),
        },
    };
});
jest.mock("next/router", () => ({
    useRouter: () => ({ query: { id: "42" }, push: jest.fn() }),
}));

import { Header } from "..";
import { useEditorStore } from "src/store/editor";

const setMeta = (meta: Record<string, unknown>) =>
    useEditorStore.setState({
        meta: {
            ...useEditorStore.getState().meta,
            title: "Stored title",
            password_protection: "",
            ...meta,
        },
    });

const renderHeader = async () => {
    render(
        <ChakraProvider>
            <Header activeItem="aivideos" />
        </ChakraProvider>,
    );
    // Let the mount effect (updateBranding) run.
    await act(() => Promise.resolve());
};

beforeEach(() => mockUpdate.mockClear());

describe("editor Header updateBranding", () => {
    it("does not write meta loaded for another video into this row", async () => {
        setMeta({ id: "7", title: "Previous video" });
        await renderHeader();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("does not write a store with no loaded id", async () => {
        setMeta({ id: undefined });
        await renderHeader();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("does not write a store restored from localStorage, even for this id", async () => {
        localStorage.setItem(
            "editor-storage",
            JSON.stringify({
                state: {
                    meta: {
                        id: "42",
                        title: "Stale tab",
                        password_protection: "",
                    },
                },
                version: 0,
            }),
        );
        await act(() => useEditorStore.persist.rehydrate());
        expect(useEditorStore.getState().meta.title).toBe("Stale tab");
        await renderHeader();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("writes this video's meta, with an empty password as null", async () => {
        setMeta({ id: "42", title: "This video" });
        await renderHeader();
        expect(mockUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                name: "This video",
                password_protection: null,
            }),
        );
    });
});
