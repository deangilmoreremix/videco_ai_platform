import React from "react";
import { render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

const mockReplace = jest.fn();
let mockSession: { isLoading: boolean; session: unknown } = {
    isLoading: true,
    session: null,
};
jest.mock("@supabase/auth-helpers-react", () => ({
    useSessionContext: () => mockSession,
}));
jest.mock("next/router", () => ({
    useRouter: () => ({ isReady: true, replace: mockReplace, query: {} }),
}));

import { AuthGuard } from "src/hoc/withAuthGuard";

const renderGuard = () =>
    render(
        <ChakraProvider>
            <AuthGuard>
                <p>secret page</p>
            </AuthGuard>
        </ChakraProvider>,
    );

beforeEach(() => {
    mockReplace.mockClear();
});

describe("AuthGuard", () => {
    it("does not redirect while the session is still loading", () => {
        mockSession = { isLoading: true, session: null };
        renderGuard();
        expect(mockReplace).not.toHaveBeenCalled();
        expect(screen.queryByText("secret page")).toBeNull();
    });

    it("redirects to login once loaded with no user", () => {
        mockSession = { isLoading: false, session: null };
        renderGuard();
        expect(mockReplace).toHaveBeenCalledWith("/auth/login");
        expect(screen.queryByText("secret page")).toBeNull();
    });

    it("renders the children when there is a user", () => {
        mockSession = { isLoading: false, session: { user: { id: "u1" } } };
        renderGuard();
        expect(mockReplace).not.toHaveBeenCalled();
        expect(screen.getByText("secret page")).toBeTruthy();
    });
});
