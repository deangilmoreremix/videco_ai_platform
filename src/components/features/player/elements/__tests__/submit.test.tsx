import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChakraProvider } from "@chakra-ui/react";
import { InteractiveForm } from "../form";
import { InteractiveQuestions } from "../questions";

const noop = () => undefined;

describe("player lead capture", () => {
    it("the form is sent as a lead for this video, with the form's name", async () => {
        const submit = jest.fn().mockResolvedValue(undefined);
        render(
            <ChakraProvider>
                <InteractiveForm
                    element={{
                        id: "f1",
                        name: "Contact form",
                        form_enable_name: true,
                        form_enable_email: true,
                        form_enable_message: true,
                        user_id: "spoofed",
                    }}
                    isLargerThan800
                    setFormSubmitting={noop}
                    submitFormData={submit}
                    id="42"
                    setFormSubmitted={noop}
                    setHideForm={noop}
                    formSubmitted={false}
                    formSubmitting={false}
                    setUpdatedPlaying={noop}
                    isEditor={false}
                />
            </ChakraProvider>,
        );
        fireEvent.change(screen.getByPlaceholderText("Name"), {
            target: { value: "Ann" },
        });
        fireEvent.change(screen.getByPlaceholderText("hello@videco.io"), {
            target: { value: "ann@x.test" },
        });
        fireEvent.change(screen.getByPlaceholderText("Why do you love us?"), {
            target: { value: "Hi" },
        });
        await act(async () => {
            fireEvent.submit(
                screen.getByPlaceholderText("Name").closest("form")!,
            );
        });
        expect(submit).toHaveBeenCalledWith("leads", {
            video_id: "42",
            name: "Ann",
            email: "ann@x.test",
            message: "Hi",
            data: {
                name: "Ann",
                email: "ann@x.test",
                message: "Hi",
                form_id: "f1",
                form_name: "Contact form",
            },
        });
    });

    it("answers carry one real session id per browser", async () => {
        localStorage.clear();
        const submit = jest.fn().mockResolvedValue(undefined);
        const ui = (
            <ChakraProvider>
                <InteractiveQuestions
                    setFormSubmitting={noop}
                    element={{
                        id: "q1",
                        name: "Your role?",
                        answer_type: "text",
                        answer_placeholder: "Type here",
                    }}
                    isLargerThan800
                    submitFormData={submit}
                    id="42"
                    setAnswerSubmitted={noop}
                    setActiveAnswerType={noop}
                    setHideQuestion={noop}
                    answerSubmitted={false}
                    activeAnswerType=""
                />
            </ChakraProvider>
        );
        const answer = async (text: string) => {
            fireEvent.change(screen.getByPlaceholderText("Type here"), {
                target: { value: text },
            });
            await act(async () => {
                fireEvent.submit(
                    screen.getByPlaceholderText("Type here").closest("form")!,
                );
            });
        };
        const view = render(ui);
        await answer("CEO");
        view.unmount();
        render(ui);
        await answer("Founder");

        const [first, second] = submit.mock.calls.map((c) => c[1]);
        expect(submit.mock.calls[0][0]).toBe("feedback");
        expect(typeof first.session_id).toBe("string");
        expect(first.session_id).not.toBe("false");
        expect(second.session_id).toBe(first.session_id);
        expect(first).toMatchObject({
            question: "Your role?",
            answer: "CEO",
            video_id: "42",
        });
        expect(first).not.toHaveProperty("user_id");
    });

    it("a failed form submit stays open with an error, not 'thank you'", async () => {
        const submit = jest.fn().mockRejectedValue(new Error("network"));
        const setFormSubmitted = jest.fn();
        const setHideForm = jest.fn();
        const setFormSubmitting = jest.fn();
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        render(
            <ChakraProvider>
                <InteractiveForm
                    element={{
                        id: "f1",
                        name: "Contact",
                        form_enable_name: true,
                    }}
                    isLargerThan800
                    setFormSubmitting={setFormSubmitting}
                    submitFormData={submit}
                    id="42"
                    setFormSubmitted={setFormSubmitted}
                    setHideForm={setHideForm}
                    formSubmitted={false}
                    formSubmitting={false}
                    setUpdatedPlaying={noop}
                    isEditor={false}
                />
            </ChakraProvider>,
        );
        await act(async () => {
            fireEvent.submit(
                screen.getByPlaceholderText("Name").closest("form")!,
            );
        });
        expect(screen.getByRole("alert").textContent).toMatch(/try again/);
        expect(setFormSubmitted).not.toHaveBeenCalled();
        expect(setHideForm).not.toHaveBeenCalled();
        expect(setFormSubmitting).toHaveBeenLastCalledWith(false);
    });

    it("a failed answer stays open with an error", async () => {
        const submit = jest.fn().mockRejectedValue(new Error("network"));
        const setAnswerSubmitted = jest.fn();
        jest.spyOn(console, "error").mockImplementation(() => undefined);
        render(
            <ChakraProvider>
                <InteractiveQuestions
                    setFormSubmitting={noop}
                    element={{
                        id: "q1",
                        name: "Your role?",
                        answer_type: "text",
                        answer_placeholder: "Type here",
                    }}
                    isLargerThan800
                    submitFormData={submit}
                    id="42"
                    setAnswerSubmitted={setAnswerSubmitted}
                    setActiveAnswerType={noop}
                    setHideQuestion={noop}
                    answerSubmitted={false}
                    activeAnswerType=""
                />
            </ChakraProvider>,
        );
        fireEvent.change(screen.getByPlaceholderText("Type here"), {
            target: { value: "CEO" },
        });
        await act(async () => {
            fireEvent.submit(
                screen.getByPlaceholderText("Type here").closest("form")!,
            );
        });
        expect(screen.getByRole("alert").textContent).toMatch(/try again/);
        expect(setAnswerSubmitted).not.toHaveBeenCalled();
    });

    it("a sent form can't be sent again, and another element's flag doesn't block it", async () => {
        const submit = jest.fn().mockResolvedValue(undefined);
        render(
            <ChakraProvider>
                <InteractiveForm
                    element={{
                        id: "f1",
                        name: "Contact",
                        form_enable_name: true,
                        form_submit_text: "Send",
                    }}
                    isLargerThan800
                    setFormSubmitting={noop}
                    submitFormData={submit}
                    id="42"
                    setFormSubmitted={noop}
                    setHideForm={noop}
                    formSubmitted={false}
                    // Another element is mid-request: this form still works.
                    formSubmitting
                    setUpdatedPlaying={noop}
                    isEditor={false}
                />
            </ChakraProvider>,
        );
        const button = screen.getByText("Send").closest("button")!;
        expect(button.disabled).toBe(false);
        const form = screen.getByPlaceholderText("Name").closest("form")!;
        await act(async () => {
            fireEvent.submit(form);
        });
        await act(async () => {
            fireEvent.submit(form);
        });
        expect(submit).toHaveBeenCalledTimes(1);
        expect(button.disabled).toBe(true);
    });
});
