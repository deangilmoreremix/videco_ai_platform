import { keyToAction, stepRate, isTypingTarget } from "../usePlayerShortcuts";

const el = (html: string) => {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    document.body.appendChild(wrap);
    return wrap.firstElementChild as HTMLElement;
};

describe("keyToAction", () => {
    it.each([
        [" ", { type: "togglePlay" }],
        ["k", { type: "togglePlay" }],
        ["K", { type: "togglePlay" }],
        ["j", { type: "seekBy", sec: -10 }],
        ["l", { type: "seekBy", sec: 10 }],
        ["ArrowLeft", { type: "seekBy", sec: -5 }],
        ["ArrowRight", { type: "seekBy", sec: 5 }],
        ["ArrowUp", { type: "volumeBy", delta: 0.1 }],
        ["ArrowDown", { type: "volumeBy", delta: -0.1 }],
        ["m", { type: "toggleMute" }],
        ["f", { type: "toggleFullscreen" }],
        ["c", { type: "toggleCaptions" }],
    ])("maps %p", (key, action) => {
        expect(keyToAction({ key })).toEqual(action);
    });

    it("maps Shift+< and Shift+> to speed", () => {
        expect(keyToAction({ key: "<", shiftKey: true })).toEqual({
            type: "speed",
            dir: -1,
        });
        expect(keyToAction({ key: ">", shiftKey: true })).toEqual({
            type: "speed",
            dir: 1,
        });
        // Layouts that report the unshifted key.
        expect(
            keyToAction({ key: ",", code: "Comma", shiftKey: true }),
        ).toEqual({ type: "speed", dir: -1 });
        // Plain comma / period do nothing.
        expect(keyToAction({ key: "," })).toBeNull();
        expect(keyToAction({ key: "." })).toBeNull();
    });

    it("ignores unrelated keys and modifier shortcuts", () => {
        expect(keyToAction({ key: "x" })).toBeNull();
        expect(keyToAction({ key: "Tab" })).toBeNull();
        expect(keyToAction({ key: "f", ctrlKey: true })).toBeNull();
        expect(keyToAction({ key: "c", metaKey: true })).toBeNull();
        expect(keyToAction({ key: "k", altKey: true })).toBeNull();
    });

    it("ignores typing in inputs, textareas, selects and contentEditable", () => {
        for (const html of [
            "<input />",
            "<textarea></textarea>",
            "<select><option>a</option></select>",
            '<div contenteditable="true"></div>',
        ]) {
            const target = el(html);
            expect(isTypingTarget(target)).toBe(true);
            for (const key of [" ", "k", "f", "m", "ArrowLeft", "c", "<"]) {
                expect(keyToAction({ key, target })).toBeNull();
            }
        }
    });

    it("lets buttons handle Space and sliders handle arrows", () => {
        const button = el("<button>Play</button>");
        expect(keyToAction({ key: " ", target: button })).toBeNull();
        expect(keyToAction({ key: "k", target: button })).toEqual({
            type: "togglePlay",
        });
        const slider = el('<div role="slider" tabindex="0"></div>');
        expect(keyToAction({ key: "ArrowLeft", target: slider })).toBeNull();
        expect(keyToAction({ key: "j", target: slider })).toEqual({
            type: "seekBy",
            sec: -10,
        });
        const plain = el("<div tabindex='0'></div>");
        expect(keyToAction({ key: " ", target: plain })).toEqual({
            type: "togglePlay",
        });
    });
});

describe("stepRate", () => {
    it("steps through the speed list and stops at the ends", () => {
        expect(stepRate(1, 1)).toBe(1.25);
        expect(stepRate(1, -1)).toBe(0.75);
        expect(stepRate(2, 1)).toBe(2);
        expect(stepRate(0.5, -1)).toBe(0.5);
        expect(stepRate(1.1, 1)).toBe(1.25);
        expect(stepRate(1.1, -1)).toBe(1);
    });
});
