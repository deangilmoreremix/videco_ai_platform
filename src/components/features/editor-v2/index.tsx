import {
    Box,
    Button,
    Grid,
    GridItem,
    Input,
    Spinner,
    Text,
    useToast,
} from "@chakra-ui/react";
import { useRouter } from "next/router";
import { supabase, pollUntilDone, firstOutputUrl } from "src/services";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "@supabase/auth-helpers-react";
import { v4 as uuidv4 } from "uuid";
import { useEditorStore } from "src/store/editor";
import { NewElements } from "./new-elements";
import { Header } from "./header";
import { Player } from "../player";
import { Upload } from "./upload";
import { FileUploader } from "react-drag-drop-files";
import ElementsLog from "../player/elements-log";
import { rem } from "polished";
import { PagePreview } from "./page-preview";
// Stack-only: Supabase + Muapi + OpenAI. No axios needed.
import { PageAiVideos } from "./page-aivideos";
import { blobUrlToBlob } from "src/utils/video";
import { useWorkspaces } from "src/store/workspace";
import { PageInsights } from "./page-insights";

export const Editor: React.FC = () => {
    const router = useRouter();
    const [videoUrl, setVideoUrl] = useState("");
    const [campaignName, setCampaignName] = useState<string>("");
    const [videoType, setVideoType] = useState("");
    const [videoId, setVideoId] = useState("");
    const { workspace } = useWorkspaces();
    const [mediaStatus, setMediaStatus] = useState("");
    const [loading, setLoading] = useState(false);
    // Id of the video whose row has finished loading (see getVideoByID).
    const [loadedId, setLoadedId] = useState<string | null>(null);
    // The last load failed (error or no row); nothing was changed.
    const [loadError, setLoadError] = useState(false);
    // Each load is stamped; only the latest one for the current route counts.
    const latestRequestRef = useRef(0);
    const routerRef = useRef(router);
    routerRef.current = router;
    const [pagePreview, setPagePreview] = useState(!!router.query.preview);
    const [pageInsights, setPageInsights] = useState(!!router.query.insights);
    const [pageAiVideos, setPageAiVideos] = useState(!!router.query.aivideos);
    const [videoOnboardReady, setVideoOnboardReady] = useState({
        ready: false,
        url: "",
        platform: "videco",
        passthrough_id: "",
        name: "",
        size: 0,
    });
    const [playing, setPlaying] = useState(false);
    const [settingsActive, setSettingsActive] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [_activeElement, setActiveElement] = useState<unknown>(null);
    const [_duration, setDuration] = useState(0);
    const {
        setVideo,
        setVideoMeta,
        meta,
        setInteractiveElements,
        setInteractiveElementsFromDB,
        video,
        interactiveElements,
    } = useEditorStore();
    const [_settingsDuration, _setSettingsDuration] = useState(0);
    const [activeTimeLineValue, setActiveTimeLineValue] = useState(3);

    const session = useSession();
    const toast = useToast();
    const user = session?.user;

    useEffect(() => {
        window.usetifulTags = { userId: user?.id };

        const script = document.createElement("script");
        script.async = true;
        script.src = "https://www.usetiful.com/dist/usetiful.js";
        script.setAttribute("id", "usetifulScript");
        script.dataset.token = process.env.NEXT_PUBLIC_USETIFUL_TOKEN;
        document.head.appendChild(script);

        return () => {
            // Cleanup script when component unmounts
            document.head.removeChild(script);
        };
    }, [user]);

    const getVideoByID = useCallback(async () => {
        const id = router.query.id;
        if (!id) return;
        const request = ++latestRequestRef.current;
        // A newer load, or a different route id by the time this one
        // finishes, makes the result stale: it must not touch any state.
        const isCurrent = () =>
            request === latestRequestRef.current &&
            String(id) === String(routerRef.current.query.id);
        setLoading(true);
        setLoadError(false);
        let res: { data: any[] | null; error: unknown };
        try {
            res = await supabase
                .from("videos")
                .select(
                    "url, name, elements, type, media_status, embed_code, campaign_name, password_protection, meta_data, endCTAlink, remove_logo, endCTAtitle, endCTAtext, brand, secondary_link, desc, primary_link, primary_text, secondary_text, platform, preview",
                )
                .match({ id });
        } catch (error) {
            res = { data: null, error };
        }
        if (!isCurrent()) return;
        const row = res.error ? undefined : res.data?.[0];
        if (!row) {
            // A failed read is not a load: leave meta, elements and loadedId
            // alone, or Header would save defaults (e.g. wipe the password).
            setLoadError(true);
            setLoading(false);
            return;
        }
        setVideoUrl(row.url);
        setCampaignName(row.campaign_name);
        setVideoType(row.type);
        setMediaStatus(row.media_status);
        // Null and a stored "false" both mean no password.
        const password = row.password_protection;
        setVideoMeta({
            id: String(id),
            title: row.name,
            desc: row.desc,
            embed_code: row.embed_code,
            platform: row.platform,
            secondary_link: row.secondary_link,
            primary_link: row.primary_link,
            primary_text: row.primary_text,
            preview: row.preview,
            secondary_text: row.secondary_text,
            password_protection:
                password && password !== "false" ? password : "",
            remove_logo: row.remove_logo,
            player: {
                bg: row.meta_data?.player?.bg,
                color: row.meta_data?.player?.color,
            },
            endCTAlink: row.endCTAlink,
            endCTAtitle: row.endCTAtitle,
            endCTAtext: row.endCTAtext,
        });
        // Always replace the persisted list, even with [], so another
        // video's elements are never kept (and later saved) here.
        setInteractiveElementsFromDB(row.elements ?? []);
        setLoadedId(String(id));
        setLoading(false);
    }, [router.query.id]);

    // Invalidate in-flight loads on unmount, so a late response can't write
    // another video's data into the shared store.
    useEffect(
        () => () => {
            latestRequestRef.current++;
        },
        [],
    );

    // A new route id is not loaded until its own row arrives.
    useEffect(() => {
        setLoadedId(null);
        setLoadError(false);
    }, [router.query.id]);

    // 2026: Auto-poll for Muapi-generated AI clones / personalized videos
    useEffect(() => {
        // Auto-poll using pollUntilComplete when video is still processing
        if (
            mediaStatus === "in_progress" &&
            videoId &&
            (router.query.clone === "true" || router.query.aivideos)
        ) {
            const signal = { cancelled: false };
            (async () => {
                try {
                    // Latest Muapi job started for this video (AI clone).
                    // videos.ai_preview holds the voice preview URL, so the
                    // job is found through jobs.input.video_id instead.
                    const { data: job } = await supabase
                        .from("jobs")
                        .select("id")
                        .eq("input->>video_id", String(videoId))
                        // Server worker jobs (provider "worker") are not
                        // Muapi jobs and are polled elsewhere.
                        .eq("provider", "muapi")
                        .order("created_at", { ascending: false })
                        .limit(1)
                        .maybeSingle();
                    if (!job?.id) return;
                    // Poll through the `api` Edge Function (the Muapi key is
                    // server-only, so the browser can't call Muapi itself).
                    const res = await pollUntilDone(job.id, { signal });
                    const finalUrl = firstOutputUrl(res);
                    if (
                        res.status === "completed" &&
                        finalUrl &&
                        !signal.cancelled
                    ) {
                        setVideoUrl(finalUrl);
                        setMediaStatus("completed");
                        // Refresh video data
                        getVideoByID();
                    }
                } catch (e) {
                    console.log("Muapi poll error (will retry)", e);
                }
            })();

            return () => {
                signal.cancelled = true;
            };
        }
    }, [mediaStatus, videoId, router.query.clone]);

    useEffect(() => {
        if (router.query.preview) {
            setPagePreview(true);
            setPageInsights(false);
        } else if (router.query.aivideos === "true") {
            setPageAiVideos(true);
            setPagePreview(false);
            setPageInsights(false);
        } else if (router.query.insights === "true") {
            setPageAiVideos(false);
            setPagePreview(false);
            setPageInsights(true);
        } else {
            setPageAiVideos(false);
            setPagePreview(false);
            setPageInsights(false);
        }
    }, [router.query.id, router.query.preview, router.query.aivideos]);
    // Adding a new element by type
    const addANewElement = async ({
        type,
    }: {
        type: "link" | "endcta" | "questions" | "form" | "calendar";
    }) => {
        setSettingsActive(!settingsActive);
        let newElement: any = {
            id: uuidv4(),
            name: "Button",
            type: type,
            url: "https://videco.io",
            pos: activeTimeLineValue,
            butonPosition: "top-left",
            time: playerRef.current?.getCurrentTime().toFixed(2),
            endTime: (Number(playerRef.current?.getCurrentTime()) + 5).toFixed(
                2,
            ),
        };

        if (type === "form") {
            newElement = {
                id: uuidv4(),
                user_id: user?.id,
                name: "Add your form title here",
                type: type,
                url: "add your hubspot form url here",
                form_submit_text: "Submit",
                form_enable_name: true,
                form_enable_email: true,
                form_enable_message: true,
                pos: activeTimeLineValue,
                time: playerRef.current?.getCurrentTime().toFixed(2),
                endTime: (
                    Number(playerRef.current?.getCurrentTime()) + 5
                ).toFixed(2),
            };
        }
        if (type === "calendar") {
            newElement = {
                id: uuidv4(),
                user_id: user?.id,
                type: type,
                url: "",
                pos: activeTimeLineValue,
                time: playerRef.current?.getCurrentTime().toFixed(2),
                endTime: (
                    Number(playerRef.current?.getCurrentTime()) + 5
                ).toFixed(2),
            };
        }
        if (type === "questions") {
            newElement = {
                id: uuidv4(),
                user_id: user?.id,
                name: "How are you today?",
                type: type,
                answers: "Good,Bad,Ok",
                answer_placeholder: "What's your email address?",
                answer_type: "list",
                pos: activeTimeLineValue,
                time: playerRef.current?.getCurrentTime().toFixed(2),
                endTime: (
                    Number(playerRef.current?.getCurrentTime()) + 5
                ).toFixed(2),
            };
        }

        //Updating the local state with the new element
        setInteractiveElements(
            interactiveElements.length > 0
                ? [...interactiveElements, newElement]
                : [newElement],
        );

        if (interactiveElements.length === 0) {
            setActiveElement(newElement);
        }

        setSettingsOpen(!settingsOpen);
    };

    const _saveTimeLineValue = (value: number) => {
        setActiveTimeLineValue(value);
    };

    useEffect(() => {
        getVideoByID();
    }, [router.query]);

    //Updating the db when a new element added or updated
    useEffect(() => {
        if (interactiveElements?.length === 0) return;
        // The element list is persisted in localStorage and isn't keyed by
        // video: never write it until this video's own row has loaded.
        if (!router.query.id || loadedId !== String(router.query.id)) return;
        const updateDb = async () => {
            try {
                await supabase
                    .from("videos")
                    .update({
                        elements: interactiveElements,
                    })
                    .eq("id", router.query.id)
                    .select()
                    .then((_res) => {
                        console.log("success..");
                    });
            } catch (error) {
                console.log("error..", error);
            }
        };
        updateDb();
    }, [interactiveElements]);

    const saveScreenRecordingToCloud = async (
        file: string | File,
        type = "webm",
    ) => {
        setLoading(true);
        const blobFile = await blobUrlToBlob(file);
        // Upload to Supabase Storage (stack: Supabase only, no Cloudinary)
        const fileName = `${user.id}-${Date.now()}-screen-record.${type}`;
        const fileToUpload = new File([blobFile], fileName, {
            type: type === "mp4" ? "video/mp4" : "video/webm",
        });

        try {
            const { uploadToStorage } = await import("src/services");
            const result = await uploadToStorage(
                fileToUpload,
                undefined,
                user.id,
            );

            setLoading(false);
            const publicUrl = result.url;
            if (router.query.id) {
                const theVideoId = router.query.id
                    ? router.query.id.toString()
                    : "";
                setVideoId(theVideoId);
            } else {
                startUpload("rand");
            }

            setVideoOnboardReady({
                ready: true,
                platform: "videco",
                url: publicUrl,
                passthrough_id: "",
                name: "",
                size: blobFile.size / (1024 * 1024),
            });
        } catch (e) {
            console.log(e);
        }
    };

    const startEditing = async (e: React.FormEvent) => {
        e.preventDefault();
        const { error, data } = await supabase
            .from("videos")
            .update({
                user_id: user?.id,
                status: "draft",
                url: videoOnboardReady.url,
                platform: videoOnboardReady?.platform ?? "videco",
                name: videoOnboardReady.name,
                meta_data: { type: ".mp4" },
                workspace_id: workspace.id,
                size: videoOnboardReady.size ?? 0,
            })
            .eq("id", videoId)
            .select("id, url");
        if (data?.[0].id) {
            if (router.query.id && router.query.varient) {
                router.push(`/campaign/steps/start?id=${router.query.id}`);
            } else {
                router.push(`/videos/edit?id=${data[0].id}&preview=true`);
            }
        }
        if (error) throw error;
    };
    const startEditingExternalVideo = async (e: React.FormEvent) => {
        e.preventDefault();
        const { error, data } = await supabase
            .from("videos")
            .insert({
                user_id: user?.id,
                status: "draft",
                url: videoOnboardReady?.url,
                passthrough_id: videoOnboardReady?.passthrough_id ?? "",
                platform: videoOnboardReady?.platform ?? "videco",
                name: videoOnboardReady.name,
                meta_data: { type: ".mp4" },
                workspace_id: workspace.id,
                size: videoOnboardReady.size ?? 0,
            })
            .select("id, url");
        if (data?.[0].id) {
            router.push(`/videos/edit?id=${data[0].id}`);
        }
        if (error) throw error;
    };
    useEffect(() => {
        const taskListener = supabase
            .channel("public:data")
            .on(
                "postgres_changes",
                { event: "UPDATE", schema: "public", table: "videos" },
                (payload) => {
                    if (
                        payload.new.id === Number(router.query.id) &&
                        payload.new.url !== ""
                    ) {
                        !videoUrl && setVideoUrl(payload.new.url);
                    }
                },
            )
            .subscribe();

        return () => {
            // Wrap the async call in a synchronous function
            const unsubscribe = async () => {
                await taskListener.unsubscribe();
            };
            unsubscribe();
        };
    }, []);
    const startUpload = async (passthrough_id: string | number) => {
        const { error, data } = await supabase
            .from("videos")
            .insert({
                user_id: user?.id,
                status: "draft",
                media_status: "in_progress",
                passthrough_id: passthrough_id,
                url: videoOnboardReady?.url,
                platform: videoOnboardReady.platform,
                name: videoOnboardReady.name,
                meta_data: { type: ".mp4" },
                workspace_id: workspace.id,
                size: videoOnboardReady.size,
            })
            .select("id");
        if (data[0].id) {
            setVideoId(data[0].id);
        }
        if (error) throw error;
    };
    // Use url
    const externalVideo = async (url: string) => {
        if (url && url.length > 3) {
            setVideoOnboardReady({
                ready: true,
                platform: "external",
                passthrough_id: "",
                url: url,
                name: "",
                size: 0,
            });
        } else {
            console.log(`${url}, video failed...`);
        }
    };
    const playerRef = useRef(null);

    useEffect(() => {
        if (playerRef.current) {
            video.seek &&
                playerRef.current.seekTo(video.seek.toString(), "seconds");
        }
    }, [playerRef.current, video.seek]);

    const deleteVideoFromId = useCallback(async () => {
        try {
            await supabase
                .from("videos")
                .update({ status: "deleted" })
                .eq("id", router.query.id)
                .select()
                .then((_res) => {
                    toast({
                        title: "Deleted",
                        description: "Your video has been deleted",
                        status: "error",
                        duration: 1000,
                        isClosable: true,
                    });
                    setTimeout(() => {
                        router.push("/videos");
                    }, 1000);
                });
        } catch (error) {
            toast({
                title: "Something went wrong",
                description:
                    "Please contact our support. Something went wrong while deleting your video.",
                status: "warning",
                duration: 1000,
                isClosable: true,
            });
        }
    }, []);

    // The aivideos / insights pages show and save `meta`, so they wait until
    // this video's row is loaded (the store may hold another video's).
    const videoLoaded =
        !!router.query.id && loadedId === String(router.query.id);
    // videoUrl outlives a route change, so an existing video's content waits
    // for its own row; with no id (a new upload) videoUrl alone is enough.
    const ownsVideo = !router.query.id || videoLoaded;
    const showVideo = !!videoUrl && ownsVideo;
    const loadFailed = (
        <Box textAlign="center" mt={rem(140)}>
            <Text mb={4}>Couldn&apos;t load this video.</Text>
            <Button onClick={() => getVideoByID()} isLoading={loading}>
                Retry
            </Button>
        </Box>
    );

    return (
        <>
            {pagePreview ? (
                <>
                    {showVideo ? (
                        <>
                            {/* Header saves meta: only once this row loaded
                                (videoUrl alone can come from realtime). */}
                            {videoLoaded && (
                                <Header
                                    activeItem="page"
                                    campaignName={campaignName}
                                    setCampaignName={setCampaignName}
                                />
                            )}
                            <PagePreview
                                mediaStatus={mediaStatus}
                                videoUrl={videoUrl}
                            />
                        </>
                    ) : loadError ? (
                        // A failed read isn't an incomplete campaign: offer a
                        // retry, not "continue" or "delete".
                        loadFailed
                    ) : loading ? (
                        <Spinner color="green.500" />
                    ) : (
                        <Box
                            textAlign="center"
                            bg="#2f3133"
                            p={12}
                            color="white"
                            rounded="md"
                            border="1px"
                            maxW="900px"
                            margin="60px auto"
                        >
                            This campaign is incomplete. Would you like to
                            continue? <br />
                            <br />
                            <Text
                                cursor="pointer"
                                onClick={() =>
                                    router.push(
                                        `/campaign/steps/start?id=${router.query.id}`,
                                    )
                                }
                                textDecor="underline"
                            >
                                Click here to continue.
                            </Text>{" "}
                            <br />
                            Would you like to delete this?
                            <Text
                                cursor="pointer"
                                onClick={() => deleteVideoFromId()}
                                color="red"
                                textDecor="underline"
                            >
                                Click here to delete
                            </Text>{" "}
                        </Box>
                    )}
                </>
            ) : pageAiVideos ? (
                videoLoaded ? (
                    <>
                        <Header activeItem="aivideos" />
                        <PageAiVideos
                            videoUrl={videoUrl}
                            videoType={videoType}
                            meta={meta}
                        />
                    </>
                ) : loadError ? (
                    loadFailed
                ) : (
                    <Spinner color="green.500" />
                )
            ) : pageInsights ? (
                videoLoaded ? (
                    <>
                        <Header activeItem="insights" />
                        <PageInsights
                            videoUrl={videoUrl}
                            videoType={videoType}
                            meta={meta}
                        />
                    </>
                ) : loadError ? (
                    loadFailed
                ) : (
                    <Spinner color="green.500" />
                )
            ) : (
                <Grid
                    p={0}
                    m={0}
                    templateRows={
                        settingsOpen ? "repeat(1, 1fr)" : "repeat(1, 1fr)"
                    }
                    templateColumns={
                        settingsOpen ? "repeat(12, 1fr)" : "repeat(12, 1fr)"
                    }
                    bg="#E6E7EA"
                    height="auto"
                >
                    {!router.query.varient && videoUrl && videoLoaded && (
                        <Header
                            campaignName={campaignName}
                            activeItem="editor"
                        />
                    )}
                    <GridItem
                        rowSpan={1}
                        colSpan={3}
                        bg="#E6E7EA"
                        display={["none", "none", "none", "block"]}
                    >
                        <Box
                            mt={rem(92)}
                            pos="relative"
                            zIndex={1}
                            maxW="328px"
                            bg="white"
                            rounded="lg"
                            ml={4}
                            p={3}
                            overflow="hidden"
                            height="84vh"
                        >
                            {ownsVideo && <ElementsLog />}
                        </Box>
                    </GridItem>
                    <GridItem
                        rowSpan={1}
                        colSpan={[12, 12, 9, 9]}
                        bg="#E6E7EA"
                        maxW={"1200px"}
                        paddingTop="42px"
                        mr={4}
                    >
                        {!router.query.varient && showVideo && (
                            <NewElements onSettingsActive={addANewElement} />
                        )}
                        {!router.query.varient && showVideo ? (
                            <Box
                                justifyContent="flex-start"
                                display="flex"
                                mt={4}
                                height={"auto"}
                                rounded="28px"
                                width={"100%"}
                                border="8px solid white"
                                flexDirection="column"
                            >
                                <Player
                                    platform={meta.platform}
                                    elements={interactiveElements}
                                    videoUrl={videoUrl}
                                    width="100%"
                                    height="520px"
                                    isEditor={true}
                                    endCTA={
                                        {
                                            link: meta.endCTAlink,
                                            title: meta.endCTAtitle,
                                            text: meta.endCTAtext,
                                        } as Record<string, unknown>
                                    }
                                    preview={
                                        videoUrl &&
                                        !videoUrl.includes("videco.s3.") &&
                                        !videoUrl.includes("youtube")
                                            ? "/default_thumb.png"
                                            : "/default_thumb.png"
                                    }
                                    playerRef={playerRef}
                                    videcoBrandingRemoved={
                                        meta.remove_logo ?? false
                                    }
                                    playing={playing}
                                    setDuration={setDuration}
                                    setPlaying={setPlaying}
                                    setVideo={setVideo}
                                />
                            </Box>
                        ) : router.query.id && loadError ? (
                            // An existing video failed to load: never offer
                            // to upload a new file into it.
                            loadFailed
                        ) : (
                            <Upload
                                isReady={videoOnboardReady.ready}
                                externalVideo={externalVideo}
                                isPorcessing={loading}
                                saveScreenRecordingToCloud={
                                    saveScreenRecordingToCloud
                                }
                            >
                                {videoOnboardReady.ready ? (
                                    <Box>
                                        <form
                                            onSubmit={
                                                videoOnboardReady.platform ===
                                                "videco"
                                                    ? startEditing
                                                    : startEditingExternalVideo
                                            }
                                        >
                                            <Input
                                                onChange={(e) =>
                                                    setVideoOnboardReady({
                                                        ...videoOnboardReady,
                                                        name: e.target.value,
                                                    })
                                                }
                                                placeholder="Video Name"
                                                required
                                            />
                                            <Button
                                                w="full"
                                                p={6}
                                                type="submit"
                                                colorScheme="teal"
                                                variant="solid"
                                                my={3}
                                            >
                                                Continue
                                            </Button>
                                        </form>
                                    </Box>
                                ) : (
                                    <Box
                                        display="flex"
                                        alignItems="center"
                                        justifyContent="center"
                                        rounded="md"
                                        mb={4}
                                        flexDirection="column"
                                    >
                                        <Box
                                            w="full"
                                            sx={{
                                                ".videcouploader": {
                                                    maxW: "100%",
                                                    height: "180px",
                                                },
                                            }}
                                        >
                                            <FileUploader
                                                maxSize={100}
                                                multiple={true}
                                                handleChange={(file) =>
                                                    saveScreenRecordingToCloud(
                                                        file,
                                                        "mp4",
                                                    )
                                                }
                                                classes="videcouploader"
                                                name="file"
                                                types={["MP4", "MOV"]}
                                            />
                                            <Text
                                                fontSize="sm"
                                                textAlign="center"
                                                mt={2}
                                            >
                                                Max file size is 100MB{" "}
                                            </Text>
                                        </Box>
                                    </Box>
                                )}
                            </Upload>
                        )}
                    </GridItem>
                </Grid>
            )}
        </>
    );
};
