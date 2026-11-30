import React, { useEffect, useRef, useState } from "react";
import { Box } from "@chakra-ui/react";
import { Rect, TextLayer, clamp, pointInRect } from "src/lib/imageEditing";
import { outputSize } from "src/lib/imageEditing";
import { EditState, renderEdit } from "./render";

type Props = {
    oriented: HTMLCanvasElement;
    state: EditState;
    opaqueSource: boolean;
    selectedTextId: string | null;
    onSelectText: (id: string | null) => void;
    onMoveText: (id: string, patch: Partial<TextLayer>) => void;
    /** render failure message ("" once rendering works again) */
    onError?: (message: string) => void;
    maxDisplay?: { width: number; height: number };
};

/**
 * Live render of the final output (crop, resize, filters, WebGL sharpen,
 * text) at display resolution. Repaints are coalesced into one frame.
 * Text layers can be dragged directly on the preview.
 */
export const OutputPreview: React.FC<Props> = ({
    oriented,
    state,
    opaqueSource,
    selectedTextId,
    onSelectText,
    onMoveText,
    onError,
    maxDisplay = { width: 880, height: 540 },
}) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const boxesRef = useRef<Rect[]>([]);
    const [boxes, setBoxes] = useState<Rect[]>([]);
    const drag = useRef<{ id: string; offX: number; offY: number } | null>(
        null,
    );

    const crop = state.crop ?? {
        x: 0,
        y: 0,
        width: oriented.width,
        height: oriented.height,
    };
    const out = outputSize(crop, state.maxWidth);
    const dpr =
        typeof window !== "undefined"
            ? Math.min(2, window.devicePixelRatio || 1)
            : 1;
    const fit = Math.min(
        1,
        maxDisplay.width / out.width,
        maxDisplay.height / out.height,
    );
    const scale = Math.min(1, fit * dpr);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const raf = requestAnimationFrame(() => {
            try {
                const result = renderEdit(oriented, state, {
                    scale,
                    target: canvas,
                    opaqueSource,
                });
                boxesRef.current = result.textBoxes;
                setBoxes(result.textBoxes);
                onError?.("");
            } catch (e) {
                console.log("image editor preview failed..", e);
                onError?.(
                    "Couldn't draw the preview. The image may be too large for this browser.",
                );
            }
        });
        return () => cancelAnimationFrame(raf);
    }, [oriented, state, scale, opaqueSource]);

    const toNormalized = (e: React.PointerEvent) => {
        const r = canvasRef.current?.getBoundingClientRect();
        if (!r?.width) return null;
        return {
            x: (e.clientX - r.left) / r.width,
            y: (e.clientY - r.top) / r.height,
        };
    };

    const hit = (p: { x: number; y: number }) => {
        for (let i = state.textLayers.length - 1; i >= 0; i--) {
            const b = boxesRef.current[i];
            if (b && pointInRect(p.x, p.y, b)) return state.textLayers[i];
        }
        return null;
    };

    const onPointerDown = (e: React.PointerEvent) => {
        const p = toNormalized(e);
        if (!p) return;
        const layer = hit(p);
        onSelectText(layer?.id ?? null);
        if (!layer) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        drag.current = {
            id: layer.id,
            offX: p.x - layer.x,
            offY: p.y - layer.y,
        };
    };

    const onPointerMove = (e: React.PointerEvent) => {
        const p = toNormalized(e);
        if (!p) return;
        const d = drag.current;
        const el = e.currentTarget as HTMLElement;
        if (!d) {
            el.style.cursor = hit(p) ? "move" : "default";
            return;
        }
        onMoveText(d.id, {
            x: clamp(p.x - d.offX, 0, 1),
            y: clamp(p.y - d.offY, 0, 1),
        });
    };

    const endDrag = () => {
        drag.current = null;
    };

    const selectedIndex = state.textLayers.findIndex(
        (l) => l.id === selectedTextId,
    );
    const sel = selectedIndex >= 0 ? boxes[selectedIndex] : null;
    const displayW = Math.round(out.width * fit);
    const displayH = Math.round(out.height * fit);

    return (
        <Box
            position="relative"
            w={`${displayW}px`}
            maxW="100%"
            sx={{
                touchAction: "none",
                aspectRatio: `${displayW} / ${displayH}`,
            }}
            userSelect="none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            data-testid="output-preview"
        >
            <canvas
                ref={canvasRef}
                style={{ width: "100%", height: "100%", display: "block" }}
            />
            {sel && (
                <Box
                    position="absolute"
                    pointerEvents="none"
                    left={`${sel.x * 100}%`}
                    top={`${sel.y * 100}%`}
                    w={`${sel.width * 100}%`}
                    h={`${sel.height * 100}%`}
                    outline="2px dashed"
                    outlineColor="teal.300"
                    outlineOffset="3px"
                    borderRadius="sm"
                />
            )}
        </Box>
    );
};
