import { Box, Text, Input, Textarea, Button } from "@chakra-ui/react";
import { Formik } from "formik";
import { FiArrowRight } from "react-icons/fi";

export const InteractiveForm = ({
    element,
    isLargerThan800,
    setFormSubmitting,
    submitFormData,
    id,
    setFormSubmitted,
    setHideForm,
    formSubmitted,
    // Kept for callers; the button uses its own Formik state instead.
    formSubmitting: _formSubmitting,
    setUpdatedPlaying,
    isEditor,
}: {
    element: {
        id: string;
        name?: string;
        form_enable_name?: boolean;
        form_enable_email?: boolean;
        form_enable_message?: boolean;
        form_submit_text?: string;
        user_id?: string;
    };
    isLargerThan800: boolean;
    setFormSubmitting: (value: boolean) => void;
    submitFormData: (
        url: string,
        data: Record<string, unknown>,
    ) => Promise<void>;
    id: string;
    setFormSubmitted: (value: boolean) => void;
    setHideForm: (value: boolean) => void;
    formSubmitted: boolean;
    formSubmitting: boolean;
    setUpdatedPlaying: (value: boolean) => void;
    isEditor: boolean;
}) => (
    <Box
        key={element.id}
        zIndex={990}
        border="1px solid"
        borderColor="gray.500"
        backgroundColor="white"
        pos="absolute"
        flexDirection={"column"}
        display={"flex"}
        px={6}
        bg="#055256"
        color={"black"}
        minW={isLargerThan800 ? "300px" : "100%"}
        py={2}
        height={"100%"}
        maxWidth={"32%"}
        opacity={0.9}
        justifyContent="center"
        alignItems={"center"}
        rounded="md"
        right={0}
        top={0}
    >
        <Formik
            initialValues={{
                name: "",
                email: "",
                message: "",
            }}
            onSubmit={async (values, { setStatus }) => {
                setFormSubmitting(true);
                setStatus(undefined);
                try {
                    // Saved as a lead (the Leads page and analytics read
                    // `leads`); the server attributes it to the video owner.
                    await submitFormData("leads", {
                        video_id: id,
                        name: values.name,
                        email: values.email,
                        message: values.message,
                        data: {
                            ...values,
                            form_id: element?.id,
                            form_name: element?.name,
                        },
                    });
                    // Stays disabled until it closes: a second click would
                    // create a second lead.
                    setStatus("done");
                    setFormSubmitted(true);
                    setTimeout(() => {
                        setHideForm(true);
                    }, 1000);
                } catch (e) {
                    // Keep the form open so the viewer can try again.
                    console.error("Lead form submit failed", e);
                    setStatus("error");
                } finally {
                    setFormSubmitting(false);
                }
            }}
        >
            {({ handleChange, handleSubmit, values, status, isSubmitting }) => (
                <form
                    onSubmit={(e) => {
                        if (status === "done" || formSubmitted) {
                            e.preventDefault();
                            return;
                        }
                        handleSubmit(e);
                    }}
                    style={{
                        width: "100%",
                    }}
                >
                    <Text
                        fontSize="lg"
                        fontWeight="bold"
                        color={"white"}
                        w="full"
                        mt={2}
                        mb={2}
                        lineHeight="1.2"
                    >
                        {element?.name}
                    </Text>
                    {element?.form_enable_name && (
                        <Box position="relative" w="full">
                            <Text
                                rounded="lg"
                                color="white"
                                zIndex={9}
                                fontSize="xs"
                                px={3}
                                pb={1}
                            >
                                Your Name
                            </Text>
                            <Input
                                bg="white"
                                fontSize="sm"
                                rounded="3xl"
                                padding="10px"
                                color="blak"
                                required
                                placeholder="Name"
                                name="name"
                                type="text"
                                onChange={handleChange}
                                value={values.name}
                            />
                        </Box>
                    )}
                    {element?.form_enable_email && (
                        <Box position="relative" w="full" mt={2}>
                            <Text
                                rounded="lg"
                                color="white"
                                zIndex={9}
                                fontSize="xs"
                                px={3}
                                pb={1}
                            >
                                Your Email
                            </Text>
                            <Input
                                bg="white"
                                fontSize="sm"
                                required
                                rounded="3xl"
                                padding="10px"
                                color="blak"
                                type="textarea"
                                onChange={handleChange}
                                value={values.email}
                                name="email"
                                placeholder="hello@videco.io"
                            />
                        </Box>
                    )}
                    {element?.form_enable_message && (
                        <Box position="relative" w="full" mt={2}>
                            <Text
                                rounded="lg"
                                color="white"
                                zIndex={9}
                                fontSize="xs"
                                px={3}
                                pb={1}
                            >
                                Message{" "}
                            </Text>
                            <Textarea
                                bg="white"
                                fontSize="sm"
                                rounded="2xl"
                                padding="10px"
                                color="blak"
                                height={20}
                                onChange={handleChange}
                                value={values.message}
                                name="message"
                                placeholder="Why do you love us?"
                            />
                        </Box>
                    )}
                    {formSubmitted && (
                        <Text color="white" mt={6}>
                            Thank you for submitting this form!
                        </Text>
                    )}
                    {status === "error" && (
                        <Text color="red.200" mt={6} role="alert">
                            Couldn&apos;t send. Please try again.
                        </Text>
                    )}
                    <Button
                        bg="white"
                        w="full"
                        fontSize="sm"
                        rounded="3xl"
                        type="submit"
                        fontWeight="normal"
                        padding="2px"
                        mt={6}
                        // This form's own request, not the player-wide flag
                        // that other elements also set.
                        isLoading={isSubmitting}
                        isDisabled={status === "done" || formSubmitted}
                        variant="outline"
                    >
                        {element?.form_submit_text}
                    </Button>
                    <Text
                        as="span"
                        w="full"
                        cursor={"pointer"}
                        my={2}
                        fontSize="sm"
                        textAlign="right"
                        color="white"
                        display="flex"
                        onClick={() => {
                            setUpdatedPlaying(true);
                            if (!isEditor) {
                                setHideForm(true);
                            }
                        }}
                        justifyContent="flex-end"
                        alignItems="center"
                    >
                        Skip{" "}
                        <FiArrowRight
                            style={{
                                marginLeft: "3px",
                            }}
                        />
                    </Text>
                </form>
            )}
        </Formik>
    </Box>
);
