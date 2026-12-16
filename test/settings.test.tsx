import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

// profiles lookups wait until the test resolves them, per user id.
const mockLookups: Record<string, (r: unknown) => void> = {};
jest.mock("src/services", () => ({
    supabase: {
        from: () => ({
            select: () => ({
                eq: (_col: string, id: string) => ({
                    maybeSingle: () =>
                        new Promise((resolve) => {
                            mockLookups[id] = resolve;
                        }),
                }),
            }),
        }),
        auth: { signOut: jest.fn() },
    },
}));
let mockSession = {
    user: { id: "user-a", email: "a@x.test", user_metadata: {} },
};
jest.mock("@supabase/auth-helpers-react", () => ({
    useSession: () => mockSession,
}));
jest.mock("@components/common/sidebar", () => ({
    Sidebar: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@components/common/header", () => ({ Header: () => null }));
jest.mock("@components/features/invite/list", () => ({
    InviteList: () => null,
}));
jest.mock("src/hoc/withAuthGuard", () => ({
    AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("src/hooks/useFetchTeamData", () => ({
    useFetchTeamData: () => ({
        getTeamUserIds: () => Promise.resolve([]),
        getData: () => Promise.resolve([]),
    }),
}));
jest.mock("@components/features/api-key", () => ({
    ApiKeyManager: () => null,
}));
jest.mock("src/hooks/useUserPlan", () => ({
    useUserPlan: () => ({ getPlan: () => Promise.resolve([]) }),
}));

import SettingsPage from "../pages/settings";

// A fresh element each time, so rerender() really renders again.
const ui = () => (
    <ChakraProvider>
        <SettingsPage />
    </ChakraProvider>
);
const answer = (id: string, fullName: string) =>
    act(async () => {
        mockLookups[id]({ data: { full_name: fullName }, error: null });
        await Promise.resolve();
    });

describe("Settings account name", () => {
    it("never shows the previous user's name after the user changes", async () => {
        const view = render(ui());
        await answer("user-a", "Ann Able");
        expect(screen.getByText("Ann Able")).toBeTruthy();

        mockSession = {
            user: { id: "user-b", email: "b@x.test", user_metadata: {} },
        };
        view.rerender(ui());
        // Cleared at once, before B's lookup answers.
        expect(screen.queryByText("Ann Able")).toBeNull();
        await answer("user-b", "Bea Bold");
        expect(screen.getByText("Bea Bold")).toBeTruthy();
    });

    it("ignores a late answer for the previous user", async () => {
        mockSession = {
            user: { id: "user-a", email: "a@x.test", user_metadata: {} },
        };
        const view = render(ui());
        mockSession = {
            user: { id: "user-b", email: "b@x.test", user_metadata: {} },
        };
        view.rerender(ui());
        await answer("user-b", "Bea Bold");
        await answer("user-a", "Ann Able");
        expect(screen.getByText("Bea Bold")).toBeTruthy();
        expect(screen.queryByText("Ann Able")).toBeNull();
    });
});
