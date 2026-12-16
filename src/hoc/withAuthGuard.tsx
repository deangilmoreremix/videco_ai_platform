import { useSessionContext } from "@supabase/auth-helpers-react";
import { useRouter } from "next/router";
import { ReactNode, useEffect } from "react";
import { Spinner, Flex } from "@chakra-ui/react";

interface AuthGuardProps {
    children: ReactNode;
    redirectTo?: string;
    requireAuth?: boolean;
}

export const AuthGuard = ({
    children,
    redirectTo = "/auth/login",
    requireAuth = true,
}: AuthGuardProps) => {
    // isLoading is true until the stored session has been read; redirecting
    // before then sends signed-in users to the login page on every reload.
    const { session, isLoading } = useSessionContext();
    const router = useRouter();
    const user = session?.user;

    useEffect(() => {
        if (requireAuth && !isLoading && !user && router.isReady) {
            router.replace(redirectTo);
        }
    }, [user, isLoading, router, requireAuth, redirectTo]);

    if (requireAuth && (isLoading || !user)) {
        return (
            <Flex h="100vh" align="center" justify="center">
                <Spinner size="xl" />
            </Flex>
        );
    }

    return <>{children}</>;
};

export const withAuthGuard = <P extends Record<string, unknown>>(
    Component: React.ComponentType<P>,
    options?: Omit<AuthGuardProps, "children">,
) => {
    return function WrappedComponent(props: P) {
        return (
            <AuthGuard {...options}>
                <Component {...props} />
            </AuthGuard>
        );
    };
};
