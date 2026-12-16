import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

// Each videos read waits until the test resolves it, so tests control the
// order in which loads finish.
type Pending = { id: string; resolve: (r: unknown) => void };
const mockPending: Pending[] = [];
const mockUpdate = jest.fn();
jest.mock("src/services", () => {
    const write = () => {
        const chain = {
            eq: () => chain,
            select: () => chain,
            then: (resolve: (r: unknown) => unknown) =>
                Promise.resolve({ data: [], error: null }).then(resolve),
        };
        return chain;
    };
    const channel = {
        on: () => channel,
        subscribe: () => channel,
        unsubscribe: () => Promise.resolve(),
    };
    return {
        supabase: {
            from: () => ({
                select: () => ({
                    match: ({ id }: { id: string }) =>
                        new Promise((resolve) =>
                            mockPending.push({ id: String(id), resolve }),
                        ),
                }),
                update: (values: unknown) => {
                    mockUpdate(values);
                    return write();
                },
            }),
            channel: () => channel,
        },
        pollUntilDone: jest.fn(),
        firstOutputUrl: jest.fn(),
    };
});

const mockRouter = {
    query: { id: "42", aivideos: "true" } as Record<string, string>,
    push: jest.fn(),
    replace: jest.fn(),
    events: { on: jest.fn(), off: jest.fn() },
};
jest.mock("next/router", () => ({ useRouter: () => mockRouter }));
const mockSession = { user: { id: "owner" } };
jest.mock("@supabase/auth-helpers-react", () => ({
    useSession: () => mockSession,
}));
// Header saves meta on mount; here its presence is what's checked.
jest.mock("../header", () => ({
    Header: () => <div data-testid="header" />,
}));
jest.mock("../page-aivideos", () => ({
    PageAiVideos: ({ meta }: { meta: { title?: string } }) => (
        <div data-testid="aivideos">{meta.title}</div>
    ),
}));
jest.mock("../page-insights", () => ({ PageInsights: () => null }));
jest.mock("../page-preview", () => ({
    PagePreview: ({ videoUrl }: { videoUrl: string }) => (
        <div data-testid="page-preview">{videoUrl}</div>
    ),
}));
// The real player lazy-loads react-player, which jest can't run.
jest.mock("../../player", () => ({
    Player: ({ videoUrl }: { videoUrl: string }) => (
        <div data-testid="player">{videoUrl}</div>
    ),
}));
jest.mock("../upload", () => ({
    Upload: () => <div data-testid="upload" />,
}));

import { Editor } from "..";
import { useEditorStore } from "src/store/editor";

const row = (over: Record<string, unknown> = {}) => ({
    url: "https://x/v.mp4",
    name: "Loaded title",
    password_protection: "s3cret",
    elements: [],
    meta_data: {},
    ...over,
});
const finish = async (id: string, result: unknown) => {
    const i = mockPending.findIndex((p) => p.id === id);
    expect(i).toBeGreaterThanOrEqual(0);
    const [p] = mockPending.splice(i, 1);
    await act(async () => {
        p.resolve(result);
        await Promise.resolve();
    });
};
const renderEditor = () =>
    render(
        <ChakraProvider>
            <Editor />
        </ChakraProvider>,
    );
const restoredMeta = {
    ...useEditorStore.getState().meta,
    title: "Restored title",
    password_protection: "",
};

beforeEach(() => {
    mockPending.length = 0;
    mockUpdate.mockClear();
    mockRouter.query = { id: "42", aivideos: "true" };
    useEditorStore.setState({ meta: restoredMeta, interactiveElements: [] });
});

describe("Editor video load", () => {
    it.each([
        ["an error", { data: null, error: { message: "network" } }],
        ["no row", { data: [], error: null }],
    ])(
        "a failed read (%s) changes nothing and offers a retry",
        async (_, result) => {
            renderEditor();
            await finish("42", result);
            expect(screen.getByText("Couldn't load this video.")).toBeTruthy();
            expect(screen.queryByTestId("header")).toBeNull();
            expect(useEditorStore.getState().meta).toEqual(restoredMeta);
            expect(mockUpdate).not.toHaveBeenCalled();

            fireEvent.click(screen.getByText("Retry"));
            await finish("42", { data: [row()], error: null });
            expect(screen.getByTestId("header")).toBeTruthy();
            expect(useEditorStore.getState().meta).toMatchObject({
                id: "42",
                title: "Loaded title",
                password_protection: "s3cret",
            });
        },
    );

    it("ignores a load that finishes after the route moved on", async () => {
        mockRouter.query = { id: "7", aivideos: "true" };
        const view = renderEditor();
        mockRouter.query = { id: "42", aivideos: "true" };
        view.rerender(
            <ChakraProvider>
                <Editor />
            </ChakraProvider>,
        );
        // 42 loads first, then the slow read for 7 arrives.
        await finish("42", { data: [row({ name: "Forty-two" })], error: null });
        await finish("7", { data: [row({ name: "Seven" })], error: null });
        expect(useEditorStore.getState().meta).toMatchObject({
            id: "42",
            title: "Forty-two",
        });
        expect(screen.getByTestId("aivideos").textContent).toBe("Forty-two");
    });

    it("replaces persisted elements with the video's empty list", async () => {
        useEditorStore.setState({
            interactiveElements: [
                { id: "other", name: "Other video's button" } as never,
            ],
        });
        renderEditor();
        await finish("42", { data: [row({ elements: [] })], error: null });
        expect(useEditorStore.getState().interactiveElements).toEqual([]);
        // Nothing to save, and certainly not the other video's element.
        expect(mockUpdate).not.toHaveBeenCalledWith(
            expect.objectContaining({ elements: expect.anything() }),
        );
    });

    it("the landing-page view offers a retry, not 'campaign incomplete'", async () => {
        mockRouter.query = { id: "42", preview: "true" };
        renderEditor();
        await finish("42", { data: null, error: { message: "network" } });
        expect(screen.getByText("Couldn't load this video.")).toBeTruthy();
        expect(screen.queryByText(/This campaign is incomplete/)).toBeNull();
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it("the editor view never offers an upload for a video that failed to load", async () => {
        mockRouter.query = { id: "42" };
        renderEditor();
        await finish("42", { data: null, error: { message: "network" } });
        expect(screen.getByText("Couldn't load this video.")).toBeTruthy();
        expect(screen.queryByTestId("upload")).toBeNull();

        fireEvent.click(screen.getByText("Retry"));
        await finish("42", { data: [row()], error: null });
        expect(screen.queryByText("Couldn't load this video.")).toBeNull();
        expect(screen.getByTestId("header")).toBeTruthy();
    });

    it.each([
        ["landing-page", { preview: "true" }, "page-preview"],
        ["editor", {}, "player"],
    ])(
        "the %s view never shows the previous video while another loads or fails",
        async (_, extra, testId) => {
            mockRouter.query = { id: "7", ...extra };
            const view = renderEditor();
            await finish("7", {
                data: [row({ url: "https://x/seven.mp4" })],
                error: null,
            });
            expect(screen.getByTestId(testId).textContent).toBe(
                "https://x/seven.mp4",
            );

            mockRouter.query = { id: "42", ...extra };
            view.rerender(
                <ChakraProvider>
                    <Editor />
                </ChakraProvider>,
            );
            // Loading 42: nothing of 7 is on screen.
            expect(screen.queryByTestId(testId)).toBeNull();

            await finish("42", { data: null, error: { message: "network" } });
            expect(screen.getByText("Couldn't load this video.")).toBeTruthy();
            expect(screen.queryByTestId(testId)).toBeNull();
            expect(screen.queryByTestId("header")).toBeNull();
        },
    );

    it("ignores a load that finishes after the editor unmounted", async () => {
        const element = { id: "late", name: "Late button" } as never;
        const view = renderEditor();
        view.unmount();
        await finish("42", {
            data: [row({ elements: [element] })],
            error: null,
        });
        expect(useEditorStore.getState().interactiveElements).toEqual([]);
    });
});
