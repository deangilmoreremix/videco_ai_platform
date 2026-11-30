import React, { useCallback, useEffect, useRef, useState } from "react";
// 2026 Migration: AI personalization available via <PersonalizationPanel /> (see src/components/features/ai/PersonalizationPanel.tsx)
import {
    Box,
    Spinner,
    Text,
    Link,
    Flex,
    Select,
    Button,
    useToast,
    Editable,
    EditableInput,
    EditablePreview,
    Input,
    useEditableControls,
    ButtonGroup,
    IconButton,
    Switch,
    Tooltip,
    useDisclosure,
    Modal,
    ModalBody,
    ModalCloseButton,
    ModalContent,
    ModalFooter,
    ModalHeader,
    ModalOverlay,
} from "@chakra-ui/react";
import { useRouter } from "next/router";
import { useSession } from "@supabase/auth-helpers-react";
import { supabase, pollUntilDone } from "src/services";
import { useEditorStore } from "src/store/editor";
import { AudioRecorder } from "react-audio-voice-recorder";
import { processAIVideos } from "src/services/api/createAIPreview";
import { enqueueWorkerJob, runLimited } from "src/services/api/workerJobs";
import { useFetchTeamData } from "src/hooks/useFetchTeamData";
import {
    FiArrowLeft,
    FiArrowRight,
    FiCheck,
    FiEdit2,
    FiInfo,
    FiMic,
} from "react-icons/fi";
import { useUserPlan } from "src/hooks/useUserPlan";
import { uploadVideoToStorageDirect } from "src/services/api/combineVideos";
import { createAIPreview } from "src/services/api/createAIPreview";
import { rem } from "polished";
import { UploadV2 } from "@components/features/editor-v2/upload/v2";
import { PersonalizationPanel } from "src/components/features/ai/PersonalizationPanel";
import { FileUploader } from "react-drag-drop-files";
import { blobUrlToBlob } from "src/utils/video";
import { greetings, reader, the_greeting, the_text } from "src/utils/voice";
import { StepImport } from "@components/features/editor-v2/page-aivideos/steps/import";
import { MdDeleteOutline } from "react-icons/md";
import { CheckIcon, CloseIcon } from "@chakra-ui/icons";
import { useWorkspaces } from "src/store/workspace";
import { FaLinkedin } from "react-icons/fa";

const Start: React.FC = () => {
    const [plan, _setPlan] = useState<{ plan_name?: string } | null>(null);
    const [loading, setLoading] = useState(true);
    const [videoLoading, setVideoLoading] = useState(false);
    const [, setJobsGenerated] = useState(false);
    const [voiceCloningEnabled, setVoiceCloningEnabled] = useState(true);
    const [linkedinCookie, setLinkedinCookie] = useState("");
    const [canContinue, setCanContinue] = useState(false);
    const linkedinModal = useDisclosure();
    const [campaignName, setCampaignName] = useState("");
    const [voiceID, setVoiceID] = useState<string>("");
    const [language, setLanguage] = useState("english");
    const [greeting, setGreeting] = useState<string>("Hello");
    const { workspace } = useWorkspaces();
    const [_videoData, setVideoData] =
        useState<Array<{ id: string; name?: string; status?: string }>>();
    const [video, setVideo] = useState<{
        url?: string;
        preview?: string;
    } | null>(null);
    const [originalVideoPubId, setOriginalVideoPubId] = useState<string>("");
    const [voiceRecordingStarted, setVoiceRecordingStarted] =
        useState<boolean>(false);
    const [jobUpdateMessages, setJobUpdateMessages] = useState<string>(
        "Generating an AI preview for you",
    );
    const [, setReadyToGenerate] = useState(false);
    const [csvCompleted, _setCsvCompleted] = useState(false);

    const [userAudio, setUserAudio] = useState<string | null>(null);
    const [fullname, setFullname] = useState<string>("");
    const [background, setBackground] = useState<string>("website");
    // "lipsync": Muapi lip-sync of the greeting (default).
    // "server_intro": personalized intro rendered by the server worker.
    const [generationMode, setGenerationMode] = useState<
        "lipsync" | "server_intro"
    >("lipsync");
    const { getPlan } = useUserPlan();
    const [aiIntro, setAiIntro] = useState<string | null>(null);
    const [jobUpdates, setJobUpdates] = useState("pending");
    const [csvData, setCsvData] = useState<
        Array<{
            fname?: string;
            lname?: string;
            email?: string;
            website?: string;
            phone?: string;
        }>
    >([]);
    const runningJobID = useRef<string>("");
    const session = useSession();
    const toast = useToast();
    const user = session?.user;

    const getFullName = useCallback(async () => {
        try {
            setLoading(true);
            const { data, error, status } = await supabase
                .from("profiles")
                .select(`full_name, onboard_completed`)
                .eq("id", user?.id)
                .single();

            if (error && status !== 406) {
                throw error;
            }
            if (data.full_name) {
                setFullname(data.full_name);
                setLoading(false);
            }
        } catch (error) {
            console.log(error);
        }
    }, [user, supabase]);

    const router = useRouter();
    const { getData } = useFetchTeamData();
    const { clearVideo } = useEditorStore();

    useEffect(() => {
        const plan = async () => {
            const fetchPlan = await getPlan(user?.id);

            _setPlan(fetchPlan?.[0] ?? null);
        };
        plan();
    }, [user, supabase]);
    const getProfile = useCallback(async () => {
        try {
            setLoading(true);
            getFullName();
            const data = await getData("videos", {
                col: "status",
                val: "deleted",
            });

            if (data) {
                setVideoData(data ?? []);
            }
        } catch (error) {
            console.log(error);
        } finally {
            setLoading(false);
        }
        clearVideo();
    }, [user, supabase]);

    useEffect(() => {
        getProfile();
    }, [user, getProfile]);

    useEffect(() => {
        // Subscribe to the `jobs` table for status changes.
        const subscription = supabase
            .channel("custom-all-channel")
            .on(
                "postgres_changes",
                {
                    event: "UPDATE",
                    schema: "public",
                    table: "jobs",
                    filter: "status=eq.completed", // Status should be completed.
                },
                (payload) => {
                    if (payload.new.id === runningJobID.current) {
                        setJobUpdates(payload.new.status);
                        setJobUpdateMessages(
                            "Voice cloning is done. Peparing the audio player",
                        );
                    }
                },
            )
            .subscribe();

        // Cleanup subscription when component unmounts
        return () => {
            supabase.removeChannel(subscription);
        };
    }, []);
    const addAudioElement = async (blob) => {
        const url = URL.createObjectURL(blob);
        setUserAudio(url);
        try {
            const result = await uploadVideoToStorageDirect(url);
            const startJob = await createAIPreview({
                audio: result?.data?.public_url || "",
                video_id: router.query.id,
                language: language,
                userId: user.id,
                userName: fullname,
                email: user.email,
                greeting: the_greeting(language, greeting),
                text: the_text(language),
            });
            if (startJob) {
                runningJobID.current = (
                    startJob as { data: { job_id: string } }
                ).data.job_id;
                // The voice clone + preview finish inside the request, often
                // before the realtime subscription sees the job, so complete
                // the step from the poll result too.
                pollUntilDone(runningJobID.current)
                    .then((res) => {
                        if (res.status === "completed") {
                            setJobUpdates("completed");
                            setJobUpdateMessages(
                                "Voice cloning is done. Peparing the audio player",
                            );
                        } else if (res.status === "failed") {
                            setJobUpdateMessages(
                                "Something went wrong with ai voice creation. Please refresh and try again.",
                            );
                        }
                    })
                    .catch((e) => console.warn("[preview] polling failed:", e));
                setJobUpdateMessages(
                    "AI is generating your voice. This might take a few minutes. Hang on. Please don't close this window.",
                );
            }
        } catch (e) {
            setJobUpdateMessages(
                "Something went wrong with ai voice creation. Please refresh and try again.",
            );
        }
    };
    const getVoiceid = useCallback(async () => {
        try {
            setLoading(true);
            const { data, error, status } = await supabase
                .from("profiles")
                .select(`ai_voice_id`)
                .eq("id", user?.id)
                .single();

            if (error && status !== 406) {
                throw error;
            }
            if (data.ai_voice_id) {
                setVoiceID(data.ai_voice_id);
                setLoading(false);
            }
        } catch (error) {
            setLoading(false);
            console.log(error);
        }
    }, [user, supabase]);
    const getPreviewAudioFromDB = async () => {
        try {
            const { data, error: _error } = await supabase
                .from("videos")
                .select("ai_preview")
                .eq("id", router.query.id);
            if (data) {
                setAiIntro(data[0].ai_preview);
            }
        } catch (error) {
            console.log("error..", error);
            setJobUpdateMessages(
                "Could not find the final audio preview. Please refreish and try agian.",
            );
        }
    };
    const getVideoFromDB = async () => {
        try {
            const { data, error: _error } = await supabase
                .from("videos")
                .select("url, preview, campaign_name")
                .eq("id", router.query.id);
            if (data) {
                setVideo(data[0]);
                setCampaignName(data[0]?.campaign_name);
                setOriginalVideoPubId(
                    data[0]?.url.split("/").pop().replace(".mp4", ""),
                );
            }
        } catch (error) {
            console.log("error..", error);
        }
    };
    useEffect(() => {
        if (jobUpdates === "completed") {
            getPreviewAudioFromDB();
            getVoiceid();
        }
    }, [jobUpdates]);
    useEffect(() => {
        if (router.query.id) {
            getVideoFromDB();
        }
    }, [router]);
    function EditableControls() {
        const {
            isEditing,
            getSubmitButtonProps,
            getCancelButtonProps,
            getEditButtonProps,
        } = useEditableControls();

        return isEditing ? (
            <>
                <ButtonGroup
                    justifyContent="center"
                    size="sm"
                    ml={2}
                    pos="relative"
                >
                    <IconButton
                        aria-label="Check"
                        icon={<CheckIcon />}
                        {...getSubmitButtonProps()}
                    />
                    <IconButton
                        aria-label="close"
                        icon={<CloseIcon />}
                        {...getCancelButtonProps()}
                    />
                </ButtonGroup>
            </>
        ) : (
            <Flex justifyContent="center" ml={2}>
                <IconButton
                    size="sm"
                    aria-label="edit"
                    bg="transparent"
                    icon={<FiEdit2 />}
                    {...getEditButtonProps()}
                />
            </Flex>
        );
    }

    const startUpload = async (url: string, size: number) => {
        const { error } = await supabase
            .from("videos")
            .update({
                user_id: user?.id,
                status: "draft",
                media_status: "in_progress",
                passthrough_id: "no",
                preview: "/default_thumb.png",
                url: url,
                platform: "videco",
                type: "Personalized Campaign",
                name: (Math.random() + 1).toString(36).substring(7),
                meta_data: { type: ".mp4" },
                workspace_id: workspace.id,
                size: size,
            })
            .eq("id", router.query.id)
            .select("id");
        getVideoFromDB();
        if (error) throw error;
    };
    const deleteVideoOnly = async () => {
        const { error, data } = await supabase
            .from("videos")
            .update({
                preview: "",
                url: "",
            })
            .eq("id", router.query.id)
            .select("id");
        setVideo(data?.[0] as { url?: string; preview?: string } | null);
        if (error) throw error;
    };
    const updateCampaignName = async (name: string) => {
        const { error } = await supabase
            .from("videos")
            .update({
                campaign_name: name,
            })
            .eq("id", router.query.id);
        if (error) throw error;
    };
    const saveVideo = async (file, type = "webm") => {
        setVideoLoading(true);
        const blobFile = await blobUrlToBlob(file);
        // Create a FormData object and append the file
        const videoFile =
            type === "mp4"
                ? file[0]
                : new File(
                      [blobFile],
                      `${user.id}-${Date.now()}-screen-record.webm`,
                      { type: "video/webm" },
                  );

        try {
            const { uploadToStorage } = await import("src/services");
            const result = await uploadToStorage(videoFile);
            const publicUrl = result.url;
            setVideoLoading(false);
            if (publicUrl) {
                startUpload(
                    publicUrl,
                    new File([blobFile], "test").size / (1024 * 1024),
                );
            } else {
                console.error("Upload API did not return publicUrl");
            }
        } catch (e) {
            console.log(e);
            setVideoLoading(false);
        }
    };
    const convertCsvData = (
        data,
    ): Array<{
        fname?: string;
        lname?: string;
        email?: string;
        website?: string;
        phone?: string;
    }> => {
        // Extract the keys from the first sub-array
        const keys = data[0];

        // Map over the remaining arrays to create objects
        const result = data.slice(1).map((item) => {
            // Create an object with keys mapped to corresponding values
            return keys.reduce((acc, key, index) => {
                acc[key] = item[index];
                return acc;
            }, {});
        });
        return result;
    };

    const updateAIDB = async (
        email: string,
        fname: string,
        lname: string,
        website: string,
    ) => {
        try {
            const { error: _error, data } = await supabase
                .from("ai_videos")
                .upsert({
                    user_id: user.id,
                    og_video_id: router.query.id,
                    og_video_url: "",
                    url: "",
                    preview: "",
                    status: "pending",
                    notes: "",
                    contact: {
                        fname: fname,
                        lname: lname,
                        email: email,
                        website: website,
                    },
                })
                .select();
            return data;
        } catch (error) {
            console.log(error);
        }
    };

    const confirmCSVUpload = async (data) => {
        const requiredItems = ["fname", "lname", "email", "website"];
        if (plan.plan_name === "lite" && data.length > 101) {
            alert("Only 100 contact allowed for your plan");
        } else if (plan.plan_name === "growth" && data.length > 1501) {
            alert("Only 1000 contact allowed for your plan");
        } else if (plan.plan_name === "scale" && data.length > 3001) {
            alert("Only 1000 contact allowed in free trail");
        } else if (plan.plan_name === "enterprise" && data.length > 5001) {
            alert("Only 1000 contact allowed in free trail");
        } else {
            const hasAllItems = requiredItems.every((item) =>
                data?.[0].includes(item),
            );

            if (!hasAllItems) {
                toast({
                    title: "Your CSV does not contain all the headers correctly.",
                    description:
                        "It should have: fname, lname and email as headers",
                    status: "error",
                    duration: 2500,
                    isClosable: true,
                });
            } else {
                setCsvData(data);
            }

            setReadyToGenerate(true);
            _setCsvCompleted(true);
            setCanContinue(true);
            setLoading(false);
        }
    };
    /**
     * Server worker renders: at most 3 enqueue requests at a time. A 429
     * (daily limit) stops the run; a lead the server rejects gets its
     * ai_videos row marked failed so the generate step shows it as failed.
     */
    const enqueueServerIntros = async (): Promise<void> => {
        const leads = convertCsvData(csvData);
        let queued = 0;
        let failed = 0;
        let quotaMessage = "";
        const { started } = await runLimited(leads, 3, async (el) => {
            const dbData = await updateAIDB(
                el.email,
                el.fname,
                el.lname,
                el.website,
            );
            const aiVideoId = dbData?.[0]?.id;
            const res = await enqueueWorkerJob("personalized_intro", {
                video_id: router.query.id,
                ai_video_id: aiVideoId,
                first_name: el.fname || "there",
                greeting: the_greeting(language, greeting),
                website:
                    background === "website" && el.website
                        ? el.website
                        : undefined,
            });
            if (res.ok) {
                queued++;
                return true;
            }
            failed++;
            if (aiVideoId) {
                await supabase
                    .from("ai_videos")
                    .update({ status: "failed", notes: res.error })
                    .eq("id", aiVideoId);
            }
            if (res.status === 429) {
                quotaMessage = res.error;
                return false; // stop: every further lead would fail too
            }
            return true;
        });
        const notStarted = leads.length - started;
        if (quotaMessage) {
            toast({
                title: "Daily limit reached",
                description: `${quotaMessage}. ${queued} video(s) queued, ${failed} failed, ${notStarted} not started. Try the rest tomorrow.`,
                status: "error",
                duration: null,
                isClosable: true,
            });
        } else if (failed) {
            toast({
                title: `${failed} video(s) could not be queued`,
                description: `${queued} queued. The failed leads are marked as failed; check their website and name.`,
                status: "warning",
                duration: 9000,
                isClosable: true,
            });
        } else {
            toast({
                title: `${queued} personalized video(s) queued`,
                status: "success",
                duration: 4000,
                isClosable: true,
            });
        }
    };

    const generateVideosAndUploadCSV = async () => {
        if (generationMode === "server_intro") {
            await enqueueServerIntros();
            setJobsGenerated(true);
            return;
        }
        convertCsvData(csvData).forEach(async (el) => {
            // Store the lead's website only; the LinkedIn session cookie is
            // sent to the server for the screenshot and never saved.
            const dbData = await updateAIDB(
                el.email,
                el.fname,
                el.lname,
                el.website,
            );

            const startJob = (await processAIVideos({
                og_video_public_id: originalVideoPubId,
                // Lipsync needs a fetchable URL. Do not send video_id here:
                // the server would overwrite the template video with each
                // lead's personalised result.
                video_url: video?.url,
                voice_id: voiceID,
                background: background,
                ai_video_id: dbData?.[0].id,
                language: language,
                greeting: the_greeting(language, greeting),
                text: el.fname,
                website: el.website,
                voiceCloningEnabled: voiceCloningEnabled,
            })) as { data?: { job_id?: string } };
            // Drive the job to completion; the poll updates ai_videos,
            // which the generate step's realtime subscription listens to.
            if (startJob?.data?.job_id) {
                pollUntilDone(startJob.data.job_id).catch((e) =>
                    console.warn("[campaign] polling failed:", e),
                );
            }
        });
        setJobsGenerated(true);
    };
    const continueToNextStep = async () => {
        if (csvCompleted) {
            setLoading(true);
            if (generationMode === "server_intro") {
                // Wait for the (rate-limited) enqueue so its result is shown.
                await generateVideosAndUploadCSV();
            } else {
                generateVideosAndUploadCSV();
            }
            setLoading(false);
            router.push(`/videos/edit?id=${router.query.id}&preview=true`);
        }
    };

    async function handleDownload(url: string) {
        try {
            startUpload(url, 12);
        } catch (error) {
            console.error("Error downloading the video", error);
        }
    }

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
                <Box>
                    <Box
                        zIndex={9}
                        pos="relative"
                        bg="#FCFCFC"
                        display="flex"
                        justifyContent="space-between"
                        py={3}
                        px={6}
                        boxShadow="md"
                    >
                        <Box
                            display="flex"
                            flexDir="column"
                            alignItems="flex-start"
                        >
                            <Text>
                                {campaignName && (
                                    <Editable
                                        textAlign="center"
                                        defaultValue={campaignName}
                                        fontSize="20"
                                        isPreviewFocusable={false}
                                        display="flex"
                                        alignItems={"center"}
                                        onSubmit={(value) => {
                                            updateCampaignName(value);
                                            setCampaignName(value);
                                        }}
                                        pos="relative"
                                    >
                                        <EditablePreview />
                                        {/* Here is the custom input */}
                                        <Input as={EditableInput} />
                                        <EditableControls />
                                    </Editable>
                                )}
                            </Text>
                            <Link
                                href="/campaign"
                                display="flex"
                                color="#9C9F9F"
                                justifyContent="center"
                                fontSize="14px"
                                alignItems="center"
                            >
                                <FiArrowLeft
                                    style={{
                                        marginRight: "3px",
                                    }}
                                />
                                Dashboard
                            </Link>
                        </Box>
                        {/* Steps */}
                        <Box>
                            <Button
                                colorScheme="brand"
                                bg="#05405A"
                                fontSize={rem(16)}
                                border={0}
                                fontWeight="400"
                                rounded="full"
                            >
                                <Text
                                    bg="white"
                                    display="flex"
                                    justifyContent="center"
                                    alignItems="center"
                                    fontSize="12px"
                                    p={2}
                                    rounded="full"
                                    color="black"
                                    width="20px"
                                    mr="2"
                                    height="20px"
                                >
                                    1
                                </Text>
                                Prepare files
                            </Button>
                            <Button
                                variant="outline"
                                fontSize={rem(16)}
                                ml={2}
                                border={0}
                                fontWeight="400"
                                onClick={() =>
                                    router.push(
                                        `?id=${router.query.id}&preview=true`,
                                    )
                                }
                                color="#9C9F9F"
                                rounded="full"
                            >
                                <Text
                                    bg="#9C9F9F"
                                    display="flex"
                                    justifyContent="center"
                                    alignItems="center"
                                    p={2}
                                    fontSize="12px"
                                    rounded="full"
                                    color="white"
                                    width="20px"
                                    mr="2"
                                    height="20px"
                                >
                                    2
                                </Text>
                                Landing page
                            </Button>
                            <Button
                                variant="outline"
                                fontSize={rem(16)}
                                ml={2}
                                border={0}
                                fontWeight="400"
                                color="#9C9F9F"
                                rounded="full"
                                onClick={() =>
                                    router.push(
                                        `?id=${router.query.id}&aivideos=true`,
                                    )
                                }
                            >
                                <Text
                                    bg="#9C9F9F"
                                    display="flex"
                                    justifyContent="center"
                                    alignItems="center"
                                    p={2}
                                    fontSize="12px"
                                    rounded="full"
                                    color="white"
                                    width="20px"
                                    mr="2"
                                    height="20px"
                                >
                                    3
                                </Text>
                                Share
                            </Button>
                        </Box>
                    </Box>
                    <Box
                        pos="relative"
                        zIndex={9}
                        m="22px auto"
                        maxW="920px"
                        w="full"
                        px={10}
                        pt={6}
                        pb={12}
                        my={12}
                        sx={{
                            ".videcouploader": {
                                width: "full",
                                height: "full",
                                paddingY: "12",
                                bg: "#DDEAF1",
                                color: "black",
                            },
                        }}
                        bg="#FBFBFB"
                        border={
                            video && video.preview
                                ? "1px solid #DDEAF1"
                                : "2px solid #53ADD4"
                        }
                        rounded="3xl"
                    >
                        {video && video.preview ? (
                            <FiCheck
                                style={{
                                    position: "absolute",
                                    left: "-58px",
                                }}
                                color="#53ADD4"
                                size={50}
                            />
                        ) : (
                            <Box
                                pos="absolute"
                                color="#53ADD4"
                                left="-58"
                                fontSize="6xl"
                                fontWeight="bold"
                            >
                                1
                            </Box>
                        )}
                        <Text
                            fontSize="30"
                            fontWeight="semibold"
                            textAlign="left"
                            color="#05405A"
                            mt={6}
                        >
                            Upload or record your video
                        </Text>
                        <Text fontSize="16" textAlign="left" mt={1} mb={3}>
                            Upload or record the video you want to share with
                            your prospects. If you use voice cloning, make sure
                            the video starts with you saying 'Hey there'.{"  "}
                            <Text
                                as="span"
                                fontWeight="bold"
                                border="1px solid #05405A"
                                _hover={{
                                    bg: "#05405A",
                                    color: "white",
                                }}
                                p={1}
                                fontSize="sm"
                                px={3}
                                rounded="md"
                                cursor="pointer"
                                onClick={() =>
                                    handleDownload("/default_thumb.png")
                                }
                            >
                                Use example video
                            </Text>
                        </Text>
                        {video && video.preview ? (
                            <Box display="flex" alignItems="flex-start" mt={6}>
                                <video src={video.url} controls width={400} />
                                <MdDeleteOutline
                                    fill="#05405A"
                                    size={22}
                                    cursor="pointer"
                                    onClick={deleteVideoOnly}
                                />
                            </Box>
                        ) : (
                            <UploadV2
                                isReady={true}
                                id={router.query.id as string}
                                externalVideo={(_url: string) => undefined}
                                handleDownload={handleDownload}
                                isPorcessing={videoLoading}
                                saveScreenRecordingToCloud={async () =>
                                    undefined
                                }
                            >
                                <Box
                                    width="full"
                                    mr={4}
                                    sx={{
                                        ".videcouploader": {
                                            maxWidth: "90%",
                                            minWidth: "100%",
                                            width: "90%",
                                            background: "#F7F9FA",
                                            borderColor: "#DDEAF1",
                                            flexDir: "column",
                                        },
                                        ".videcouploader span": {
                                            fontSize: "15px",
                                            marginTop: "6px",
                                        },
                                        ".videcouploader span.file-types": {
                                            paddingLeft: "15px",
                                        },
                                        ".videcouploader path": {
                                            fill: "#05405A",
                                        },
                                    }}
                                >
                                    <FileUploader
                                        maxSize={100}
                                        multiple={true}
                                        handleChange={(file) =>
                                            saveVideo(file, "mp4")
                                        }
                                        label="Upload from your computer"
                                        classes="videcouploader"
                                        name="file"
                                        types={["MP4", "MOV"]}
                                    />
                                </Box>
                            </UploadV2>
                        )}
                        <Box mt={5}>
                            <Text
                                fontSize="16"
                                textAlign="left"
                                color="#05405A"
                            >
                                Select a background option for your video.
                                <Text
                                    as="span"
                                    fontWeight="bold"
                                    textDecor="underline"
                                    fontSize="16"
                                    ml={1}
                                    cursor="pointer"
                                    onClick={() =>
                                        window.open(
                                            "https://roadmap.videco.io/p/videco-video-generation-backgrounds-tbyhDq",
                                            "_blank",
                                        )
                                    }
                                >
                                    Learn more here.
                                </Text>
                            </Text>
                            <Select
                                mt={1}
                                border="1px solid black"
                                width="md"
                                defaultValue={background}
                                onChange={(el) =>
                                    setBackground(el.target.value)
                                }
                            >
                                <option value="no_bg">No Background</option>
                                <option value="website">
                                    Website/LinkedIn (Dynamic)
                                </option>
                                <option value="secondery" disabled>
                                    Multiple Backgrounds (Coming soon)
                                </option>
                                <option value="secondery" disabled>
                                    Secondary video (Coming soon)
                                </option>
                            </Select>
                            <Text
                                fontSize="16"
                                textAlign="left"
                                color="#05405A"
                                mt={4}
                            >
                                How should each lead's video be made?
                            </Text>
                            <Select
                                mt={1}
                                border="1px solid black"
                                width="md"
                                value={generationMode}
                                onChange={(el) =>
                                    setGenerationMode(
                                        el.target.value as
                                            | "lipsync"
                                            | "server_intro",
                                    )
                                }
                            >
                                <option value="lipsync">
                                    AI voice greeting (lip-sync)
                                </option>
                                <option value="server_intro">
                                    Render personalized intro (server)
                                </option>
                            </Select>
                        </Box>
                    </Box>
                    <Box
                        pos="relative"
                        zIndex={9}
                        m="22px auto"
                        maxW="920px"
                        w="full"
                        bg="#FBFBFB"
                        px={6}
                        py={6}
                        mt={100}
                        border={
                            voiceRecordingStarted && !userAudio
                                ? "2px solid #53ADD4"
                                : "1px solid #DDEAF1"
                        }
                        rounded="3xl"
                    >
                        {aiIntro ? (
                            <FiCheck
                                style={{
                                    position: "absolute",
                                    left: "-58px",
                                }}
                                color="#588B8E"
                                size={50}
                            />
                        ) : (
                            <Box
                                pos="absolute"
                                left="-58"
                                color={
                                    voiceRecordingStarted && !userAudio
                                        ? "#53ADD4"
                                        : "#DDEAF1"
                                }
                                fontSize="6xl"
                                fontWeight="bold"
                            >
                                2
                            </Box>
                        )}
                        <Text
                            fontSize="30"
                            fontWeight="semibold"
                            textAlign="left"
                            color="#05405A"
                            bg="#FBFBFB"
                            as="span"
                            mt={16}
                        >
                            <Flex
                                justifyContent="space-between"
                                alignContent="center"
                                alignItems="center"
                                direction="row"
                            >
                                <Flex
                                    color={
                                        voiceCloningEnabled
                                            ? "#05405A"
                                            : "#DADADA"
                                    }
                                >
                                    Clone your voice{" "}
                                    <Text fontSize="12"> Beta</Text>
                                </Flex>
                                <Flex>
                                    <Text mr={2} fontSize="15">
                                        Enable
                                    </Text>
                                    <Switch
                                        colorScheme="brand"
                                        id="clone-voice"
                                        onChange={(e) => {
                                            setVoiceCloningEnabled(
                                                e.target.checked,
                                            );
                                            setVoiceRecordingStarted(false);
                                        }}
                                        defaultChecked={voiceCloningEnabled}
                                    />
                                </Flex>
                            </Flex>
                        </Text>
                        {voiceRecordingStarted && !userAudio ? (
                            <Box
                                bg="#F6FAFA"
                                py={2}
                                color="#05405A"
                                px={4}
                                rounded="md"
                                display="flex"
                                justifyContent="space-between"
                                alignContent="center"
                            >
                                <Text fontSize="16" textAlign="left">
                                    1. Select your language
                                </Text>
                                <FiArrowRight />
                                <Text fontSize="16" textAlign="left">
                                    2. Press record
                                </Text>
                                <FiArrowRight />
                                <Text fontSize="16" textAlign="left">
                                    3. Read the text
                                </Text>
                                <FiArrowRight />
                                <Text fontSize="16" textAlign="left">
                                    Record at least 15 seconds
                                </Text>
                            </Box>
                        ) : (
                            <Text
                                fontSize="16"
                                textAlign="left"
                                mt={1}
                                mb={3}
                                color={
                                    voiceCloningEnabled ? "#05405A" : "#9C9F9F"
                                }
                            >
                                {aiIntro ? (
                                    <>
                                        The voice cloning is complete. Our AI
                                        will generate greetings with your voice
                                        and place them at the beginning of each
                                        video within your campaigns.
                                    </>
                                ) : (
                                    <>
                                        You have not recorded your voice yet.
                                        Our AI will generate greetings with your
                                        voice and place them at the beginning of
                                        each video within your campaign.
                                    </>
                                )}
                            </Text>
                        )}

                        {!voiceRecordingStarted && (
                            <Button
                                bg="#05405A"
                                color="white"
                                fontWeight="400"
                                leftIcon={<FiMic />}
                                colorScheme="brand"
                                _hover={{
                                    bg: "#4991A1",
                                }}
                                disabled={voiceCloningEnabled ? false : true}
                                onClick={() => setVoiceRecordingStarted(true)}
                            >
                                Continue with voice recording
                                {voiceCloningEnabled}
                            </Button>
                        )}
                        {voiceRecordingStarted && (
                            <>
                                <Flex>
                                    <Box
                                        mt="6"
                                        rounded="md"
                                        display="flex"
                                        justifyContent="center"
                                        flexDir="column"
                                        border={
                                            aiIntro ? 0 : "1px solid #05405A"
                                        }
                                        bg={aiIntro ? "#F6F6F6" : "transparent"}
                                        borderStyle="dashed"
                                        p={4}
                                        maxW={aiIntro ? "full" : 522}
                                        width="full"
                                        alignItems="center"
                                    >
                                        {!userAudio && (
                                            <>
                                                <Box
                                                    display="flex"
                                                    width="full"
                                                    mb={6}
                                                    alignItems="center"
                                                    justifyContent="space-between"
                                                >
                                                    <Select
                                                        width="auto"
                                                        minW="auto"
                                                        margin="0 auto"
                                                        border={0}
                                                        defaultValue="english"
                                                        cursor="pointer"
                                                        onChange={(e) =>
                                                            setLanguage(
                                                                e.target.value,
                                                            )
                                                        }
                                                    >
                                                        <option value="english">
                                                            English
                                                        </option>
                                                        <option value="french">
                                                            French
                                                        </option>
                                                        <option value="german">
                                                            German
                                                        </option>
                                                        <option value="spanish">
                                                            Spanish
                                                        </option>
                                                        <option value="portuguese">
                                                            Portuguese
                                                        </option>
                                                        <option value="portuguese_br">
                                                            Portuguese
                                                            (Brazilian)
                                                        </option>
                                                        <option value="dutch">
                                                            Dutch
                                                        </option>
                                                        <option value="italian">
                                                            Italian
                                                        </option>
                                                        <option value="turkish">
                                                            Turkish
                                                        </option>
                                                        <option value="swedish">
                                                            Swedish
                                                        </option>
                                                        <option value="polish">
                                                            Polish
                                                        </option>
                                                        <option value="danish">
                                                            Danish
                                                        </option>
                                                        <option value="norwegian">
                                                            Norwegian
                                                        </option>
                                                    </Select>
                                                </Box>

                                                <Box mb={3}>
                                                    <Text fontSize={18}>
                                                        {reader(language)}
                                                    </Text>
                                                </Box>

                                                <Box
                                                    _hover={{
                                                        bg: "#53ADD4",
                                                    }}
                                                    sx={{
                                                        ".audio-recorder-mic ":
                                                            {
                                                                bg: "#6EC2D4",
                                                                order: 5,
                                                                rounded:
                                                                    "lg !important",
                                                                _hover: {
                                                                    bg: "#53ADD4",
                                                                },
                                                            },
                                                        ".audio-recorder-timer":
                                                            {
                                                                order: 1,
                                                            },
                                                        ".audio-recorder": {
                                                            bg: "#6EC2D4",
                                                        },
                                                        ".audio-recorder-visualizer":
                                                            {
                                                                order: 2,
                                                            },
                                                        ".audio-recorder-options":
                                                            {
                                                                order: 2,
                                                            },

                                                        ".audio-recorder-options[data-testid='ar_cancel']":
                                                            {
                                                                display: "none",
                                                            },
                                                    }}
                                                    rounded="full"
                                                >
                                                    <AudioRecorder
                                                        onRecordingComplete={
                                                            addAudioElement
                                                        }
                                                        audioTrackConstraints={{
                                                            noiseSuppression:
                                                                true,
                                                            echoCancellation:
                                                                true,
                                                        }}
                                                        showVisualizer={false}
                                                        downloadOnSavePress={
                                                            false
                                                        }
                                                        downloadFileExtension="mp3"
                                                    />
                                                </Box>
                                            </>
                                        )}
                                        {userAudio && (
                                            <Box
                                                textAlign="center"
                                                fontWeight="400"
                                                color="#05405A"
                                            >
                                                <Text fontSize="16px">
                                                    Your Voice:
                                                </Text>
                                                <audio
                                                    style={{
                                                        marginTop: "4px",
                                                        border: "1px solid",
                                                        borderRadius: "32px",
                                                    }}
                                                    src={userAudio}
                                                    controls
                                                ></audio>
                                            </Box>
                                        )}
                                    </Box>
                                    <Box
                                        mt={8}
                                        ml={4}
                                        height={
                                            userAudio && !aiIntro
                                                ? "160"
                                                : "auto "
                                        }
                                        bg={
                                            (userAudio && !aiIntro) || aiIntro
                                                ? "#F7F9FA"
                                                : "transparent "
                                        }
                                        border={
                                            (userAudio && !aiIntro) || aiIntro
                                                ? "1px solid #4991A1"
                                                : "0"
                                        }
                                        rounded="md"
                                        pos="relative"
                                    >
                                        {userAudio && !aiIntro && (
                                            <Box
                                                mt={2}
                                                display="flex"
                                                textAlign="center"
                                                padding={4}
                                                flexDir="column"
                                                alignItems="center"
                                            >
                                                <Spinner mb={4} />
                                                <Text>{jobUpdateMessages}</Text>
                                            </Box>
                                        )}
                                        {aiIntro ? (
                                            <Flex p={5} flexDir="column">
                                                {aiIntro && (
                                                    <Box
                                                        textAlign="center"
                                                        fontWeight="400"
                                                        fontSize={14}
                                                        minW="400px"
                                                        color="#05405A"
                                                    >
                                                        <Text fontSize="16px">
                                                            AI Voice Preview:
                                                        </Text>
                                                        <audio
                                                            style={{
                                                                marginTop:
                                                                    "5px",
                                                                margin: "0 auto",
                                                            }}
                                                            src={aiIntro}
                                                            controls
                                                        ></audio>
                                                    </Box>
                                                )}
                                                <Box
                                                    p={0}
                                                    py={3}
                                                    mb="4"
                                                    color="black"
                                                    pos="absolute"
                                                    right={-6}
                                                    top={-2}
                                                    _hover={{
                                                        color: "#166183",
                                                    }}
                                                    width={20}
                                                    w="auto"
                                                    cursor="pointer"
                                                    onClick={() => {
                                                        setAiIntro("");
                                                        setUserAudio("");
                                                        router.reload();
                                                    }}
                                                >
                                                    <MdDeleteOutline
                                                        size="20"
                                                        style={{
                                                            marginLeft: "22px",
                                                        }}
                                                    />
                                                </Box>
                                            </Flex>
                                        ) : (
                                            <>
                                                {!userAudio && !aiIntro && (
                                                    <>
                                                        <Text
                                                            fontSize="16"
                                                            as="span"
                                                            display="flex"
                                                        >
                                                            <FiInfo
                                                                size={29}
                                                                style={{
                                                                    marginRight:
                                                                        "6px",
                                                                }}
                                                            />
                                                            Background noise,
                                                            echo and unclear
                                                            speech may influence
                                                            the quality.
                                                        </Text>
                                                        <Text
                                                            fontSize="16"
                                                            as="span"
                                                            mt={6}
                                                            display="flex"
                                                        >
                                                            <FiInfo
                                                                size={32}
                                                                style={{
                                                                    marginRight:
                                                                        "6px",
                                                                }}
                                                            />
                                                            The AI generated
                                                            greetings will be in
                                                            the language you
                                                            select for this
                                                            recording.
                                                        </Text>
                                                    </>
                                                )}
                                            </>
                                        )}
                                    </Box>
                                </Flex>

                                <Box mt={4}>
                                    <Text>
                                        Select the greeting AI will use to
                                        address your prospects (Beta):
                                    </Text>

                                    <PersonalizationPanel
                                        lead={{ name: "", company: "" }}
                                        onScriptGenerated={(script) => {
                                            // prefill AI script input for campaign flows
                                            // find the ai script textarea and set its value
                                            setAiIntro(script);
                                        }}
                                    />

                                    <Flex mt={2}>
                                        {language === "english" &&
                                            greetings.en.map((myGreeting) => (
                                                <Box
                                                    border="1px solid #4991A1"
                                                    rounded="md"
                                                    py={2}
                                                    px={3}
                                                    onClick={() =>
                                                        setGreeting(myGreeting)
                                                    }
                                                    mr={2}
                                                    fontSize="16px"
                                                    bg="#F7F9FA"
                                                    cursor="pointer"
                                                    display="flex"
                                                    justifyContent="center"
                                                    alignItems="center"
                                                >
                                                    <Text mr={2}>
                                                        {myGreeting} ||FNAME||{" "}
                                                    </Text>
                                                    {myGreeting ===
                                                        greeting && (
                                                        <FiCheck color="#4991A1" />
                                                    )}
                                                </Box>
                                            ))}
                                        {language === "french" &&
                                            greetings.fr.map((myGreeting) => (
                                                <Box
                                                    border="1px solid #4991A1"
                                                    rounded="md"
                                                    py={2}
                                                    onClick={() =>
                                                        setGreeting(myGreeting)
                                                    }
                                                    px={3}
                                                    mr={2}
                                                    fontSize="16px"
                                                    bg="#F7F9FA"
                                                    cursor="pointer"
                                                    display="flex"
                                                    justifyContent="center"
                                                    alignItems="center"
                                                >
                                                    <Text mr={2}>
                                                        {myGreeting} ||FNAME||{" "}
                                                    </Text>
                                                    {myGreeting ===
                                                        greeting && (
                                                        <FiCheck color="#4991A1" />
                                                    )}
                                                </Box>
                                            ))}
                                        {language === "spanish" &&
                                            greetings.sp.map((myGreeting) => (
                                                <Box
                                                    border="1px solid #4991A1"
                                                    rounded="md"
                                                    py={2}
                                                    px={3}
                                                    mr={2}
                                                    onClick={() =>
                                                        setGreeting(myGreeting)
                                                    }
                                                    fontSize="16px"
                                                    bg="#F7F9FA"
                                                    cursor="pointer"
                                                    display="flex"
                                                    justifyContent="center"
                                                    alignItems="center"
                                                >
                                                    <Text mr={2}>
                                                        {myGreeting} ||FNAME||{" "}
                                                    </Text>
                                                    {myGreeting ===
                                                        greeting && (
                                                        <FiCheck color="#4991A1" />
                                                    )}
                                                </Box>
                                            ))}
                                    </Flex>
                                </Box>
                            </>
                        )}
                    </Box>
                    <Box
                        pos="relative"
                        zIndex={9}
                        m="22px auto"
                        maxW="920px"
                        w="full"
                        px={6}
                        py={6}
                        mt={100}
                        border={
                            !aiIntro && voiceCloningEnabled
                                ? "1px solid #DDEAF1"
                                : "2px solid #53ADD4"
                        }
                        rounded="3xl"
                        bg="#FBFBFB"
                    >
                        <Text
                            fontSize="30"
                            fontWeight="semibold"
                            textAlign="left"
                            color="#05405A"
                            pos="relative"
                            as="span"
                            display="block"
                        >
                            {csvCompleted ? (
                                <FiCheck
                                    style={{
                                        position: "absolute",
                                        left: "-78px",
                                        top: "0",
                                    }}
                                    color="#588B8E"
                                    size={50}
                                />
                            ) : (
                                <Box
                                    pos="absolute"
                                    left="-78"
                                    color={
                                        voiceRecordingStarted && !userAudio
                                            ? "#53ADD4"
                                            : "#DDEAF1"
                                    }
                                    fontSize="6xl"
                                    fontWeight="bold"
                                >
                                    3
                                </Box>
                            )}
                            Import your leads (CSV file)
                        </Text>

                        <Text fontSize="16" textAlign="left" mt={1} mb={6}>
                            Upload your list of contacts. We will use the first
                            names of your contact list to create the AI intros.
                            <Text
                                as="span"
                                fontWeight="bold"
                                textDecor="underline"
                                cursor="pointer"
                                ml={2}
                            >
                                <Link textDecor="underline" href="/example.csv">
                                    Use example
                                </Link>
                            </Text>
                        </Text>
                        <Tooltip
                            hasArrow
                            label="You can have both LinkedIn profiles and website in your CSV website colomn. If you have LinkedIn you need to provide the li_at cookie value "
                            bg="#588B8E"
                        >
                            <Modal
                                isOpen={linkedinModal.isOpen}
                                onClose={linkedinModal.onClose}
                            >
                                <ModalOverlay />
                                <ModalContent>
                                    <ModalHeader>Connect LinkedIn</ModalHeader>
                                    <ModalCloseButton />
                                    <ModalBody>
                                        Add your li_at cookie value here:
                                        <Input
                                            placeholder="li_at cookie"
                                            mt={2}
                                            onChange={(e) =>
                                                setLinkedinCookie(
                                                    e.target.value,
                                                )
                                            }
                                            defaultValue={linkedinCookie}
                                            border="1px solid #383F40"
                                        />
                                        <Text
                                            mt={1}
                                            fontSize="sm"
                                            textDecor="underline"
                                            cursor="pointer"
                                            onClick={() =>
                                                window.open(
                                                    "https://roadmap.videco.io/p/how-to-make-personalized-videos-with-linkedin-profiles-at-sc-vaKKOS",
                                                    "_blank",
                                                )
                                            }
                                        >
                                            How to get this?
                                        </Text>
                                    </ModalBody>

                                    <ModalFooter>
                                        <Button
                                            variant="videco"
                                            mr={3}
                                            onClick={linkedinModal.onClose}
                                        >
                                            Connect
                                        </Button>
                                    </ModalFooter>
                                </ModalContent>
                            </Modal>

                            <Button
                                mb={2}
                                variant="ghost"
                                border="1px solid #383F40"
                                onClick={linkedinModal.onOpen}
                                leftIcon={<FaLinkedin />}
                            >
                                {linkedinCookie.length > 4
                                    ? "LinkedIn Connected"
                                    : "Connect LinkedIn "}
                                {linkedinCookie.length > 4 && (
                                    <Box
                                        width={3}
                                        height={3}
                                        bg="#588B8E"
                                        rounded="full"
                                        ml={2}
                                    />
                                )}
                            </Button>
                        </Tooltip>
                        <Box pos="relative">
                            <StepImport
                                onCsvDataChange={(data) =>
                                    confirmCSVUpload(data)
                                }
                                csvData={csvData}
                            />
                            {csvCompleted && (
                                <Box pos="absolute" right={-10} top={1}>
                                    <MdDeleteOutline
                                        fill="#05405A"
                                        size={22}
                                        cursor="pointer"
                                        onClick={() => {
                                            setCsvData([]);
                                            _setCsvCompleted(false);
                                        }}
                                    />
                                </Box>
                            )}
                        </Box>
                    </Box>
                    <Button
                        bg="white"
                        border="1px solid #05405A"
                        color="#05405A"
                        fontWeight="500"
                        _hover={{
                            bg: "#05405A",
                            color: "white",
                        }}
                        py={6}
                        width="400px"
                        margin="18px auto"
                        alignItems="center"
                        display="flex"
                        isDisabled={
                            !canContinue ||
                            (!aiIntro && voiceCloningEnabled) ||
                            !video
                        }
                        isLoading={loading}
                        onClick={() => continueToNextStep()}
                    >
                        Next step{" "}
                        <FiArrowRight
                            style={{
                                marginLeft: "5px",
                            }}
                        />
                    </Button>
                </Box>
            )}
        </>
    );
};
export default Start;
