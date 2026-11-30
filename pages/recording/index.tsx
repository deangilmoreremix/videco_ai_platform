import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    Alert,
    AlertDescription,
    AlertIcon,
    Box,
    Button,
    Heading,
    HStack,
    Input,
    Link,
    Spinner,
    Stack,
    Text,
    useClipboard,
} from "@chakra-ui/react";
import dynamic from "next/dynamic";
import { Sidebar } from "@components/common/sidebar";
import { useSession } from "@supabase/auth-helpers-react";
import { useFetchTeamData } from "src/hooks/useFetchTeamData";
import { useUserPlan } from "src/hooks/useUserPlan";
import { AuthGuard } from "src/hoc/withAuthGuard";
import { uploadVideoToStorageDirect } from "src/services/api/combineVideos";

// Browser-only (getUserMedia, MediaRecorder, MediaPipe): skip SSR.
const Recorder = dynamic(
    () =>
        import("@components/features/recorder/recorder").then(
            (m) => m.Recorder,
        ),
    { ssr: false, loading: () => <Spinner size="lg" /> },
);

type UploadState =
    | { status: "idle" }
    | { status: "uploading" }
    | { status: "done"; url: string }
    | { status: "error"; message: string };

const RecordingResultLink: React.FC<{ url: string }> = ({ url }) => {
    const { hasCopied, onCopy } = useClipboard(url);
    return (
        <Stack spacing={2}>
            <Text fontWeight="medium">Your recording is ready:</Text>
            <HStack>
                <Input value={url} isReadOnly aria-label="Recording link" />
                <Button onClick={onCopy}>
                    {hasCopied ? "Copied" : "Copy"}
                </Button>
            </HStack>
            <Link href={url} isExternal color="purple.500">
                Open recording
            </Link>
        </Stack>
    );
};

const RecordingContent: React.FC = () => {
    const session = useSession();
    const [, setPlan] = React.useState<string | null>(null);
    const user = session?.user;
    const [, setTeamMembers] = useState<
        Array<{
            id?: string;
            name?: string;
            role?: string;
            shared_account?: string;
            shared_account_user?: boolean;
        }>
    >();
    const { getTeamUserIds, getData } = useFetchTeamData();
    const { getPlan } = useUserPlan();
    const [, setVideos] = React.useState<number>(0);
    const [, setVideoSize] = React.useState<number>(0);

    const [upload, setUpload] = useState<UploadState>({ status: "idle" });

    const uploadingRef = useRef(false);

    const handleFinish = useCallback(async (url: string) => {
        // Guard against a second upload while one is in flight.
        if (uploadingRef.current) return;
        uploadingRef.current = true;
        setUpload({ status: "uploading" });
        try {
            const res = await uploadVideoToStorageDirect(url);
            const publicUrl = res?.data?.public_url;
            if (!publicUrl) throw new Error("No link was returned.");
            setUpload({ status: "done", url: publicUrl });
        } catch (err) {
            setUpload({
                status: "error",
                message:
                    (err as Error)?.message ||
                    "Upload failed. Please try again.",
            });
        } finally {
            uploadingRef.current = false;
            // The Recorder hands ownership of the blob URL to us.
            URL.revokeObjectURL(url);
        }
    }, []);

    const handleRecordAgain = useCallback(() => {
        setUpload({ status: "idle" });
    }, []);

    const getFullTeamMembers = async () => {
        const team = await getTeamUserIds();
        if (team) {
            setTeamMembers(team ?? []);
        }
    };
    const calculateTotalSize = (data) => {
        let totalSize = 0;
        data.forEach((item: { size: number }) => {
            totalSize += item.size;
        });
        return totalSize;
    };

    useEffect(() => {
        const plan = async () => {
            const fetchPlan = await getPlan(user?.id);
            setPlan(fetchPlan?.[0]?.plan_name);
            const data = await getData("videos", {
                col: "status",
                val: "deleted",
            });
            data && setVideoSize(calculateTotalSize(data));
            setVideos(data?.length);
        };
        plan();
        getFullTeamMembers();
    }, [session, user]);

    return (
        <>
            {!session ? (
                <Box
                    textAlign="center"
                    alignItems="center"
                    justifyContent="center"
                    display="flex"
                    flexDirection="column"
                    height="full"
                    width="full"
                >
                    <Spinner size="xl" />
                    <Link mt={7} href="/auth/login">
                        Please Login
                    </Link>
                </Box>
            ) : (
                <Sidebar>
                    <Stack spacing={4} p={{ base: 3, md: 6 }} maxW="1100px">
                        <Heading size="md">Record a video</Heading>
                        <Recorder
                            onFinish={handleFinish}
                            busy={upload.status === "uploading"}
                            onRecordAgain={handleRecordAgain}
                        />
                        {upload.status === "uploading" && (
                            <HStack role="status">
                                <Spinner size="sm" />
                                <Text>Uploading your recording…</Text>
                            </HStack>
                        )}
                        {upload.status === "error" && (
                            <Alert status="error" borderRadius="md">
                                <AlertIcon />
                                <AlertDescription>
                                    {upload.message}
                                </AlertDescription>
                            </Alert>
                        )}
                        {upload.status === "done" && (
                            <RecordingResultLink url={upload.url} />
                        )}
                    </Stack>
                </Sidebar>
            )}
        </>
    );
};

const RecordingWithAuth: React.FC = () => (
    <AuthGuard>
        <RecordingContent />
    </AuthGuard>
);

export default RecordingWithAuth;
