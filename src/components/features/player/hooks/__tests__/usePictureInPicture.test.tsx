import { act, renderHook } from "@testing-library/react";
import { usePictureInPicture } from "../usePictureInPicture";

describe("usePictureInPicture", () => {
    it("reports a refused request through onError", async () => {
        const video = document.createElement("video");
        const refusal = new DOMException("no metadata", "InvalidStateError");
        (
            video as unknown as {
                requestPictureInPicture: () => Promise<never>;
            }
        ).requestPictureInPicture = () => Promise.reject(refusal);
        const onError = jest.fn();
        const { result } = renderHook(() =>
            usePictureInPicture(video, onError),
        );
        await act(async () => {
            await result.current.toggle();
        });
        expect(onError).toHaveBeenCalledWith(refusal);
    });
});
