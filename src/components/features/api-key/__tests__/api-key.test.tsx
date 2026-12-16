import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

const mockGet = jest.fn();
const mockCreate = jest.fn();
const mockRevoke = jest.fn();
jest.mock("src/services", () => ({
    getApiKey: () => mockGet(),
    createApiKey: () => mockCreate(),
    revokeApiKey: (prefix: string) => mockRevoke(prefix),
}));

import { ApiKeyManager } from "..";

const KEY = `api_${"b2".repeat(32)}_videco.io`;
const ui = (userId = "u1", canCreate = true) => (
    <ChakraProvider>
        <ApiKeyManager userId={userId} canCreate={canCreate} />
    </ChakraProvider>
);
const renderIt = (canCreate = true) => render(ui("u1", canCreate));
const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
};
const flush = () => act(async () => undefined);

beforeEach(() => {
    jest.clearAllMocks();
    window.confirm = jest.fn(() => true);
});

describe("ApiKeyManager", () => {
    it("generates a key and shows it once, with a copy warning", async () => {
        mockGet.mockResolvedValue({ key: null });
        mockCreate.mockResolvedValue({
            key: KEY,
            key_prefix: KEY.slice(0, 12),
            created_at: "2026-12-16T00:00:00Z",
        });
        renderIt();
        await flush();
        fireEvent.click(screen.getByText("Generate API key"));
        await flush();
        expect(
            (screen.getByLabelText("Your new API key") as HTMLInputElement)
                .value,
        ).toBe(KEY);
        expect(screen.getByText(/won.t be shown again/)).toBeTruthy();
        expect(screen.getByText(`${KEY.slice(0, 12)}…`)).toBeTruthy();
        // Creating the first key needs no confirmation.
        expect(window.confirm).not.toHaveBeenCalled();
    });

    it("shows only the prefix of an existing key", async () => {
        mockGet.mockResolvedValue({
            key: { key_prefix: "api_b2b2b2b2", created_at: "2026-12-01" },
        });
        renderIt();
        await flush();
        expect(screen.getByText("api_b2b2b2b2…")).toBeTruthy();
        expect(screen.queryByLabelText("Your new API key")).toBeNull();
    });

    it("asks before regenerating, and does nothing if declined", async () => {
        mockGet.mockResolvedValue({
            key: { key_prefix: "api_b2b2b2b2", created_at: "2026-12-01" },
        });
        window.confirm = jest.fn(() => false);
        renderIt();
        await flush();
        fireEvent.click(screen.getByText("Regenerate"));
        await flush();
        expect(window.confirm).toHaveBeenCalled();
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it("revokes the key", async () => {
        mockGet.mockResolvedValue({
            key: { key_prefix: "api_b2b2b2b2", created_at: "2026-12-01" },
        });
        mockRevoke.mockResolvedValue({ revoked: true });
        renderIt();
        await flush();
        fireEvent.click(screen.getByText("Revoke"));
        await flush();
        // Only the key shown here is revoked.
        expect(mockRevoke).toHaveBeenCalledWith("api_b2b2b2b2");
        expect(screen.getByText("No API key yet.")).toBeTruthy();
    });

    it("lite members can't generate a key", async () => {
        mockGet.mockResolvedValue({ key: null });
        renderIt(false);
        await flush();
        fireEvent.click(screen.getByText("Generate API key"));
        await flush();
        expect(mockCreate).not.toHaveBeenCalled();
    });

    it("a failed lookup offers a retry, never 'Generate'", async () => {
        mockGet.mockRejectedValueOnce(new Error("network"));
        renderIt();
        await flush();
        expect(screen.getByText("Couldn't load your API key.")).toBeTruthy();
        expect(screen.queryByText("Generate API key")).toBeNull();

        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_b2b2b2b2", created_at: "2026-12-01" },
        });
        fireEvent.click(screen.getByText("Retry"));
        await flush();
        expect(screen.getByText("api_b2b2b2b2…")).toBeTruthy();
    });

    it("never shows account A's new key after switching to account B", async () => {
        mockGet.mockResolvedValue({ key: null });
        const pending = deferred<{
            key: string;
            key_prefix: string;
            created_at: string;
        }>();
        mockCreate.mockReturnValue(pending.promise);
        const view = render(ui("user-a"));
        await flush();
        fireEvent.click(screen.getByText("Generate API key"));
        view.rerender(ui("user-b"));
        await flush();
        await act(async () => {
            pending.resolve({
                key: KEY,
                key_prefix: KEY.slice(0, 12),
                created_at: "2026-12-16",
            });
        });
        expect(screen.queryByLabelText("Your new API key")).toBeNull();
        expect(screen.queryByText(`${KEY.slice(0, 12)}…`)).toBeNull();
        expect(screen.getByText("No API key yet.")).toBeTruthy();
    });

    it("ignores a revoke that finishes after switching accounts", async () => {
        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_aaaaaaaa", created_at: "2026-12-01" },
        });
        const pending = deferred<{ revoked: boolean }>();
        mockRevoke.mockReturnValue(pending.promise);
        const view = render(ui("user-a"));
        await flush();
        fireEvent.click(screen.getByText("Revoke"));
        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_bbbbbbbb", created_at: "2026-12-02" },
        });
        view.rerender(ui("user-b"));
        await flush();
        // While A's revoke is still pending, B's controls are usable.
        expect(
            (screen.getByText("Revoke").closest("button") as HTMLButtonElement)
                .disabled,
        ).toBe(false);
        expect(
            screen
                .getByText("Regenerate")
                .closest("button")
                ?.getAttribute("data-loading"),
        ).toBeNull();
        await act(async () => pending.resolve({ revoked: true }));
        expect(screen.getByText("api_bbbbbbbb…")).toBeTruthy();
    });

    it("a new account's buttons aren't stuck behind the previous account's request", async () => {
        mockGet.mockResolvedValueOnce({ key: null });
        mockCreate.mockReturnValue(new Promise(() => undefined));
        const view = render(ui("user-a"));
        await flush();
        fireEvent.click(screen.getByText("Generate API key"));
        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_bbbbbbbb", created_at: "2026-12-02" },
        });
        view.rerender(ui("user-b"));
        await flush();
        expect(
            (screen.getByText("Revoke").closest("button") as HTMLButtonElement)
                .disabled,
        ).toBe(false);
        expect(
            screen
                .getByText("Regenerate")
                .closest("button")
                ?.getAttribute("data-loading"),
        ).toBeNull();
    });

    it("ignores a revoke started before switching A→B→A", async () => {
        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_old00000", created_at: "2026-12-01" },
        });
        const pending = deferred<{ revoked: boolean }>();
        mockRevoke.mockReturnValue(pending.promise);
        const view = render(ui("user-a"));
        await flush();
        fireEvent.click(screen.getByText("Revoke"));
        mockGet.mockResolvedValueOnce({ key: null });
        view.rerender(ui("user-b"));
        await flush();
        mockGet.mockResolvedValueOnce({
            key: { key_prefix: "api_new00000", created_at: "2026-12-03" },
        });
        view.rerender(ui("user-a"));
        await flush();
        await act(async () => pending.resolve({ revoked: true }));
        // A's freshly loaded key is still shown.
        expect(screen.getByText("api_new00000…")).toBeTruthy();
    });
});
