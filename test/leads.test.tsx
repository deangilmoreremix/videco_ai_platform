import React from "react";
import { act, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

const mockRows: Array<Record<string, unknown>> = [];
jest.mock("src/services", () => ({
    supabase: {
        from: () => ({
            select: () => ({
                eq: () =>
                    Promise.resolve({
                        data: mockRows,
                        error: null,
                        status: 200,
                    }),
            }),
        }),
    },
}));
// A stable session object, as the real hook returns.
const mockSession = { user: { id: "u1" } };
jest.mock("@supabase/auth-helpers-react", () => ({
    useSession: () => mockSession,
}));
jest.mock("@components/common/sidebar", () => ({
    Sidebar: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@components/common/header", () => ({ Header: () => null }));
jest.mock("@components/common/pricing", () => () => null);
jest.mock("src/hoc/withAuthGuard", () => ({
    AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("src/hooks/useUserPlan", () => ({
    useUserPlan: () => ({ getPlan: () => Promise.resolve([]) }),
}));

import { LeadsContent } from "../pages/leads";

describe("Leads page", () => {
    it("shows the form name from new and older lead rows", async () => {
        mockRows.splice(
            0,
            mockRows.length,
            {
                id: "new",
                data: { name: "Ann", email: "a@x.test", form_name: "New form" },
            },
            {
                id: "old",
                form_name: "Old form",
                data: { name: "Bob", email: "b@x.test" },
            },
        );
        render(
            <ChakraProvider>
                <LeadsContent />
            </ChakraProvider>,
        );
        await act(async () => undefined);
        expect(screen.getByText("New form")).toBeTruthy();
        expect(screen.getByText("Old form")).toBeTruthy();
    });
});
