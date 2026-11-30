import React from "react";
import { Img, useVideoConfig } from "remotion";
import { placeBox, type Corner } from "../lib";

export type LogoProps = { url: string; position: Corner; sizePct: number };

export const LogoOverlay: React.FC<LogoProps> = ({
    url,
    position,
    sizePct,
}) => {
    const { width, height } = useVideoConfig();
    const box = placeBox(position, sizePct, width, height);
    return (
        <Img
            src={url}
            crossOrigin="anonymous"
            style={{
                position: "absolute",
                left: box.left,
                top: box.top,
                width: box.size,
                height: box.size,
                objectFit: "contain",
            }}
        />
    );
};
