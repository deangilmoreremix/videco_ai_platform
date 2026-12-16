import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

const mockGet = jest.fn();
const mockCreate = jest.fn();
const mockRevoke = jest.fn();
jest.mock("src/services", () => ({
    getApiKey: () => mockGet(),
    createApiKey: () => mockCreate(),
    revokeApiKey: () => mockRevoke(),
}));

import { ApiKeyManager } from "..";

const KEY = `api_${"b2".repeat(32)}_videco.io`;
const renderIt = (canCreate = true) =>
    render(
        <ChakraProvider>
            <ApiKeyManager userId="u1" canCreate={canCreate} />
        </ChakraProvider>,
    );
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
        expect(mockRevoke).toHaveBeenCalled();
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
});
