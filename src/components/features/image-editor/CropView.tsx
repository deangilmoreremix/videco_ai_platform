import React, { useEffect, useRef } from "react";
import { Box } from "@chakra-ui/react";
import {
    CropHandle,
    Rect,
    Size,
    moveRect,
    resizeRect,
} from "src/lib/imageEditing";

const HANDLES: { id: CropHandle; left: string; top: string; cursor: string }[] =
    [
        { id: "nw", left: "0%", top: "0%", cursor: "nwse-resize" },
        { id: "n", left: "50%", top: "0%", cursor: "ns-resize" },
        { id: "ne", left: "100%", top: "0%", cursor: "nesw-resize" },
        { id: "e", left: "100%", top: "50%", cursor: "ew-resize" },
        { id: "se", left: "100%", top: "100%", cursor: "nwse-resize" },
        { id: "s", left: "50%", top: "100%", cursor: "ns-resize" },
        { id: "sw", left: "0%", top: "100%", cursor: "nesw-resize" },
        { id: "w", left: "0%", top: "50%", cursor: "ew-resize" },
    ];

const KEY_STEP = 0.01;

type Props = {
    /** oriented image */
    image: HTMLCanvasElement;
    bounds: Size;
    crop: Rect;
    aspect: number | null;
    /** CSS filter for a live preview of adjustments */
    filter: string;
    onChange: (crop: Rect) => void;
    maxDisplay?: { width: number; height: number };
};

/**
 * Whole oriented image with a draggable crop box. The image is drawn once
 * per orientation into a display-sized canvas; the box is plain DOM in
 * percentages so dragging never repaints the image.
 */
export const CropView: React.FC<Props> = ({
    image,
    bounds,
    crop,
    aspect,
    filter,
    onChange,
    maxDisplay = { width: 880, height: 540 },
}) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{
        handle: CropHandle | "move";
        startX: number;
        startY: number;
        start: Rect;
        pxPerClient: number;
    } | null>(null);

    const fit = Math.min(
        1,
        maxDisplay.width / bounds.width,
        maxDisplay.height / bounds.height,
    );
    const displayW = Math.max(1, Math.round(bounds.width * fit));
    const displayH = Math.max(1, Math.round(bounds.height * fit));

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(displayW * dpr);
        canvas.height = Math.round(displayH * dpr);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    }, [image, displayW, displayH]);

    const onPointerDown =
        (handle: CropHandle | "move") => (e: React.PointerEvent) => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect?.width) return;
            e.preventDefault();
            e.stopPropagation();
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            drag.current = {
                handle,
                startX: e.clientX,
                startY: e.clientY,
                start: crop,
                pxPerClient: bounds.width / rect.width,
            };
        };

    const onPointerMove = (e: React.PointerEvent) => {
        const d = drag.current;
        if (!d) return;
        const dx = (e.clientX - d.startX) * d.pxPerClient;
        const dy = (e.clientY - d.startY) * d.pxPerClient;
        onChange(
            d.handle === "move"
                ? moveRect(d.start, dx, dy, bounds)
                : resizeRect(d.start, d.handle, dx, dy, aspect, bounds),
        );
    };

    const endDrag = () => {
        drag.current = null;
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        const step = bounds.width * KEY_STEP * (e.shiftKey ? 5 : 1);
        const moves: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0],
            ArrowRight: [step, 0],
            ArrowUp: [0, -step],
            ArrowDown: [0, step],
        };
        const m = moves[e.key];
        if (!m) return;
        e.preventDefault();
        onChange(moveRect(crop, m[0], m[1], bounds));
    };

    const pct = (v: number, of: number) => `${(v / of) * 100}%`;

    return (
        <Box
            ref={containerRef}
            position="relative"
            w={`${displayW}px`}
            maxW="100%"
            overflow="hidden"
            userSelect="none"
            sx={{
                touchAction: "none",
                aspectRatio: `${displayW} / ${displayH}`,
            }}
            data-testid="crop-view"
        >
            <canvas
                ref={canvasRef}
                style={{
                    width: "100%",
                    height: "100%",
                    display: "block",
                    filter: filter === "none" ? undefined : filter,
                }}
            />
            <Box
                position="absolute"
                left={pct(crop.x, bounds.width)}
                top={pct(crop.y, bounds.height)}
                w={pct(crop.width, bounds.width)}
                h={pct(crop.height, bounds.height)}
                boxShadow="0 0 0 9999px rgba(0, 0, 0, 0.55)"
                outline="2px solid white"
                cursor="move"
                tabIndex={0}
                role="group"
                aria-label="Crop area. Drag to move, use arrow keys to nudge."
                onPointerDown={onPointerDown("move")}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onKeyDown}
                _focusVisible={{
                    outline: "2px solid",
                    outlineColor: "teal.300",
                }}
                data-testid="crop-box"
            >
                {/* rule-of-thirds guides */}
                <Box
                    position="absolute"
                    inset={0}
                    pointerEvents="none"
                    bgImage="linear-gradient(to right, transparent calc(33.33% - 0.5px), rgba(255,255,255,0.45) calc(33.33% - 0.5px), rgba(255,255,255,0.45) calc(33.33% + 0.5px), transparent calc(33.33% + 0.5px), transparent calc(66.66% - 0.5px), rgba(255,255,255,0.45) calc(66.66% - 0.5px), rgba(255,255,255,0.45) calc(66.66% + 0.5px), transparent calc(66.66% + 0.5px)), linear-gradient(to bottom, transparent calc(33.33% - 0.5px), rgba(255,255,255,0.45) calc(33.33% - 0.5px), rgba(255,255,255,0.45) calc(33.33% + 0.5px), transparent calc(33.33% + 0.5px), transparent calc(66.66% - 0.5px), rgba(255,255,255,0.45) calc(66.66% - 0.5px), rgba(255,255,255,0.45) calc(66.66% + 0.5px), transparent calc(66.66% + 0.5px))"
                />
                {HANDLES.map((h) => (
                    <Box
                        key={h.id}
                        position="absolute"
                        left={h.left}
                        top={h.top}
                        w="14px"
                        h="14px"
                        // kept inside the box so edge handles are never
                        // clipped when the crop touches the image border
                        transform={`translate(-${h.left}, -${h.top})`}
                        bg="white"
                        border="1px solid"
                        borderColor="gray.600"
                        borderRadius="2px"
                        cursor={h.cursor}
                        onPointerDown={onPointerDown(h.id)}
                        onPointerMove={onPointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        data-handle={h.id}
                    />
                ))}
            </Box>
        </Box>
    );
};
