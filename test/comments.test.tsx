import React from "react";
import { render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";

// comments.video_id -> videos is many-to-one: PostgREST embeds one object.
const mockRows = [
    {
        id: "c1",
        content: "Great demo!",
        created_at: "2026-11-30T10:00:00Z",
        parent_id: null,
        video_id: 7,
        user_id: "user-1234567",
        videos: { id: 7, name: "Product tour", url: "https://x/v.mp4" },
    },
    {
        id: "c2",
        content: "Video was removed",
        created_at: "2026-11-29T10:00:00Z",
        parent_id: null,
        video_id: 8,
        user_id: "user-7654321",
        videos: null,
    },
];

jest.mock("src/services", () => {
    const query = {
        select: () => query,
        is: () => query,
        order: () => Promise.resolve({ data: mockRows, error: null }),
    };
    return { supabase: { from: () => query } };
});
const mockSession = { user: { id: "owner" } };
jest.mock("@supabase/auth-helpers-react", () => ({
    useSession: () => mockSession,
}));
jest.mock("@components/common/sidebar", () => ({
    Sidebar: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock("@components/common/header", () => ({ Header: () => null }));
jest.mock("src/hoc/withAuthGuard", () => ({
    AuthGuard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import CommentsPage from "../pages/comments";

describe("Comments page", () => {
    it("shows the video name from the embedded video object", async () => {
        render(
            <ChakraProvider>
                <CommentsPage />
            </ChakraProvider>,
        );
        expect(await screen.findByText("Product tour")).toBeTruthy();
        expect(screen.getByText("Great demo!")).toBeTruthy();
        // A comment whose video is gone still renders.
        expect(screen.getByText("Unknown video")).toBeTruthy();
    });
});
