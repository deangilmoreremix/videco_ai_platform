import React, { useCallback, useEffect, useState } from "react";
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
    const [newKey, setNewKey] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const { onCopy, hasCopied } = useClipboard(newKey ?? "");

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

    useEffect(() => {
        if (!userId) return;
        let cancelled = false;
        setLoading(true);
        setInfo(null);
        setNewKey(null);
        getApiKey()
            .then((res) => !cancelled && setInfo(res.key))
            .catch(
                (error) =>
                    !cancelled && fail("Couldn't load your API key", error),
            )
            .finally(() => !cancelled && setLoading(false));
        return () => {
            cancelled = true;
        };
    }, [userId, fail]);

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
        setBusy(true);
        try {
            const { key, ...rest } = await createApiKey();
            setNewKey(key);
            setInfo(rest);
        } catch (error) {
            fail("Failed to generate API key", error);
        } finally {
            setBusy(false);
        }
    };

    const revoke = async () => {
        if (
            !window.confirm(
                "Revoke your API key? Integrations using it stop working right away.",
            )
        ) {
            return;
        }
        setBusy(true);
        try {
            await revokeApiKey();
            setInfo(null);
            setNewKey(null);
        } catch (error) {
            fail("Failed to revoke API key", error);
        } finally {
            setBusy(false);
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
            {info ? (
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
