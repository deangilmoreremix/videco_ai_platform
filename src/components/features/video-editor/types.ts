import type { EditedVideoOverlay } from "src/remotion/compositions";
import type { EditClip } from "src/remotion/lib";

export type EditorClip = EditClip & { id: string; name: string };
export type EditorSticker = EditedVideoOverlay & { id: string; label: string };

let counter = 0;
export const newId = (prefix: string) =>
    `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;
