import React, {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import {
    Alert,
    AlertDescription,
    AlertIcon,
    Button,
    Flex,
    Input,
    InputGroup,
    InputRightElement,
    Spinner,
    Text,
    useClipboard,
    useToast,
} from "@chakra-ui/react";
import {
    createApiKey,
    getApiKey,
    revokeApiKey,
    type ApiKeyInfo,
} from "src/services";

// useLayoutEffect warns during server rendering; the effect only matters in
// the browser.
const useIsomorphicLayoutEffect =
    typeof window !== "undefined" ? useLayoutEffect : useEffect;

const formatDate = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleDateString() : "never";

/**
 * Settings card body for the integration API key. Only a prefix is stored,
 * so a new key is shown once, right after it is created.
 */
export const ApiKeyManager: React.FC<{
    userId?: string;
    /** Lite members can't create keys. */
    canCreate: boolean;
}> = ({ userId, canCreate }) => {
    const toast = useToast();
    const [info, setInfo] = useState<ApiKeyInfo | null>(null);
    const [loadError, setLoadError] = useState(false);
    // A new key is remembered with the account it belongs to, so it is never
    // shown under another account.
    const [created, setCreated] = useState<{
        owner: string;
        key: string;
    } | null>(null);
    const newKey = created && created.owner === userId ? created.key : null;
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const { onCopy, hasCopied } = useClipboard(newKey ?? "");

    // The account requests were started for: results arriving after a
    // switch to another account are dropped.
    const currentUser = useRef(userId);
    // Bumped on every account change (A→B→A too), so a request started
    // before any switch is stale even if the same account is back.
    const accountEpoch = useRef(0);
    // Runs in the commit, before any pending request can resolve against
    // the new account (no ref writes during render).
    useIsomorphicLayoutEffect(() => {
        if (currentUser.current !== userId) {
            currentUser.current = userId;
            accountEpoch.current += 1;
        }
    }, [userId]);
    const loadSeq = useRef(0);

    const fail = useCallback(
        (title: string, error: unknown) =>
            toast({
                title,
                description:
                    error instanceof Error
                        ? error.message
                        : "Please try again later.",
                status: "error",
                duration: 4000,
                isClosable: true,
            }),
        [toast],
    );

    const load = useCallback(async () => {
        if (!userId) return;
        const seq = ++loadSeq.current;
        const isCurrent = () =>
            seq === loadSeq.current && currentUser.current === userId;
        setLoading(true);
        setLoadError(false);
        try {
            const res = await getApiKey();
            if (isCurrent()) setInfo(res.key);
        } catch {
            // A failed lookup is not "no key": don't offer to generate one,
            // which would silently replace a key that may exist.
            if (isCurrent()) setLoadError(true);
        } finally {
            if (isCurrent()) setLoading(false);
        }
    }, [userId]);

    useEffect(() => {
        // A new account starts clean; a previous account's pending request
        // can't clear this flag (its completion is ignored).
        setInfo(null);
        setCreated(null);
        setBusy(false);
        load();
    }, [load]);

    const create = async () => {
        if (!canCreate) {
            toast({
                title: "Upgrade required",
                description:
                    "You need to be a Growth member to generate an API key.",
                status: "warning",
                duration: 3000,
                isClosable: true,
            });
            return;
        }
        if (
            info &&
            !window.confirm(
                "Regenerate your API key? The current key stops working right away.",
            )
        ) {
            return;
        }
        const owner = userId;
        if (!owner) return;
        const epoch = accountEpoch.current;
        const isCurrent = () => accountEpoch.current === epoch;
        setBusy(true);
        try {
            const { key, ...rest } = await createApiKey();
            if (!isCurrent()) return;
            setCreated({ owner, key });
            setInfo(rest);
        } catch (error) {
            if (isCurrent()) {
                fail("Failed to generate API key", error);
            }
        } finally {
            if (isCurrent()) setBusy(false);
        }
    };

    const revoke = async () => {
        if (
            !info ||
            !window.confirm(
                "Revoke your API key? Integrations using it stop working right away.",
            )
        ) {
            return;
        }
        const epoch = accountEpoch.current;
        const isCurrent = () => accountEpoch.current === epoch;
        setBusy(true);
        try {
            // Revokes only the key shown here, not one another tab created.
            await revokeApiKey(info.key_prefix);
            if (!isCurrent()) return;
            setInfo(null);
            setCreated(null);
        } catch (error) {
            if (!isCurrent()) return;
            fail("Failed to revoke API key", error);
            load();
        } finally {
            if (isCurrent()) setBusy(false);
        }
    };

    if (!userId) return null;
    if (loading) return <Spinner size="sm" mt={5} />;

    return (
        <>
            {newKey && (
                <>
                    <Alert status="warning" mt={5} rounded="md">
                        <AlertIcon />
                        <AlertDescription fontSize="sm">
                            Copy your key now. For your security it won&apos;t
                            be shown again.
                        </AlertDescription>
                    </Alert>
                    <InputGroup size="md" mt={3}>
                        <Input
                            pr="5rem"
                            value={newKey}
                            isReadOnly
                            aria-label="Your new API key"
                            fontFamily="mono"
                            fontSize="sm"
                        />
                        <InputRightElement width="auto">
                            <Button
                                h="1.75rem"
                                mr={2}
                                size="xs"
                                onClick={onCopy}
                            >
                                {hasCopied ? "Copied" : "Copy"}
                            </Button>
                        </InputRightElement>
                    </InputGroup>
                </>
            )}
            {loadError ? (
                <Flex mt={5} align="center" gap={3}>
                    <Text fontSize="sm" color="red.600">
                        Couldn&apos;t load your API key.
                    </Text>
                    <Button size="xs" onClick={load}>
                        Retry
                    </Button>
                </Flex>
            ) : info ? (
                <Flex mt={5} gap={3} align="center" wrap="wrap">
                    <Text fontSize="sm" fontFamily="mono">
                        {info.key_prefix}…
                    </Text>
                    <Text fontSize="xs" color="gray.500">
                        Created {formatDate(info.created_at)} · Last used{" "}
                        {formatDate(info.last_used_at)}
                    </Text>
                    <Flex gap={2} ml="auto">
                        <Button size="xs" onClick={create} isLoading={busy}>
                            Regenerate
                        </Button>
                        <Button
                            size="xs"
                            variant="outline"
                            colorScheme="red"
                            onClick={revoke}
                            isDisabled={busy}
                        >
                            Revoke
                        </Button>
                    </Flex>
                </Flex>
            ) : (
                <Flex mt={5} align="center" gap={3}>
                    <Text fontSize="sm" color="gray.600">
                        No API key yet.
                    </Text>
                    <Button size="xs" onClick={create} isLoading={busy}>
                        Generate API key
                    </Button>
                </Flex>
            )}
        </>
    );
};
