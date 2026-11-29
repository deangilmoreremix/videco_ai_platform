import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    Box,
    Button,
    HStack,
    Image,
    Input,
    Link,
    SimpleGrid,
    Spinner,
    Text,
} from "@chakra-ui/react";
import {
    OpenverseImage,
    openverseErrorMessage,
    searchOpenverseImages,
} from "src/lib/openverse";

/** Search state for Openverse with paging and in-flight cancellation. */
export function useOpenverseSearch() {
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<OpenverseImage[]>([]);
    const [page, setPage] = useState(0);
    const [pageCount, setPageCount] = useState(0);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const ctrl = useRef<AbortController | null>(null);

    useEffect(() => () => ctrl.current?.abort(), []);

    const run = useCallback(async (q: string, nextPage: number) => {
        ctrl.current?.abort();
        const c = new AbortController();
        ctrl.current = c;
        setLoading(true);
        setError("");
        try {
            const res = await searchOpenverseImages(q, {
                page: nextPage,
                license_type: "commercial",
                signal: c.signal,
            });
            if (c.signal.aborted) return;
            setResults((prev) =>
                nextPage === 1 ? res.results : [...prev, ...res.results],
            );
            setPage(nextPage);
            setPageCount(res.pageCount);
            if (nextPage === 1 && !res.results.length) {
                setError("No images found. Try different words.");
            }
        } catch (e) {
            if (c.signal.aborted) return;
            setError(openverseErrorMessage(e));
        } finally {
            if (!c.signal.aborted) setLoading(false);
        }
    }, []);

    const search = useCallback(
        (q: string) => {
            setQuery(q);
            if (!q.trim()) return;
            setResults([]);
            run(q, 1);
        },
        [run],
    );
    const loadMore = useCallback(
        () => run(query, page + 1),
        [run, query, page],
    );

    return {
        query,
        results,
        loading,
        error,
        hasMore: page > 0 && page < pageCount,
        search,
        loadMore,
    };
}

type Props = {
    onPick: (image: OpenverseImage) => void;
    autoFocus?: boolean;
};

export const StockImagePicker: React.FC<Props> = ({ onPick, autoFocus }) => {
    const [text, setText] = useState("");
    const { results, loading, error, hasMore, search, loadMore } =
        useOpenverseSearch();

    return (
        <Box w="full">
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    search(text);
                }}
            >
                <HStack>
                    <Input
                        size="sm"
                        placeholder="Search free images, e.g. mountains, office, coffee"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        autoFocus={autoFocus}
                        aria-label="Search free images"
                    />
                    <Button
                        size="sm"
                        type="submit"
                        colorScheme="teal"
                        isLoading={loading && !results.length}
                        isDisabled={!text.trim()}
                    >
                        Search
                    </Button>
                </HStack>
            </form>
            <Text fontSize="xs" color="gray.500" mt={1}>
                Openly licensed images from{" "}
                <Link href="https://openverse.org" isExternal>
                    Openverse
                </Link>
                , filtered for commercial use. Credit the creator where you
                publish.
            </Text>
            {error && (
                <Text fontSize="sm" color="orange.600" mt={2} role="status">
                    {error}
                </Text>
            )}
            {!!results.length && (
                <SimpleGrid
                    columns={{ base: 2, md: 4 }}
                    spacing={2}
                    mt={3}
                    maxH="380px"
                    overflowY="auto"
                    data-testid="stock-results"
                >
                    {results.map((img) => (
                        <Box
                            as="button"
                            type="button"
                            key={img.id}
                            onClick={() => onPick(img)}
                            title={img.attribution}
                            borderRadius="md"
                            overflow="hidden"
                            bg="gray.100"
                            textAlign="left"
                            transition="transform 120ms ease, box-shadow 120ms ease"
                            _hover={{
                                transform: "translateY(-1px)",
                                boxShadow: "md",
                            }}
                            _focusVisible={{ boxShadow: "outline" }}
                        >
                            <Image
                                src={img.thumbnail}
                                alt={img.title}
                                loading="lazy"
                                w="full"
                                h="96px"
                                objectFit="cover"
                            />
                            <Text fontSize="10px" px={1} py={0.5} noOfLines={1}>
                                {img.creator} · {img.license}
                            </Text>
                        </Box>
                    ))}
                </SimpleGrid>
            )}
            {loading && !!results.length && (
                <HStack justify="center" mt={2}>
                    <Spinner size="sm" />
                </HStack>
            )}
            {hasMore && !loading && (
                <Button size="xs" variant="ghost" mt={2} onClick={loadMore}>
                    Load more
                </Button>
            )}
        </Box>
    );
};
