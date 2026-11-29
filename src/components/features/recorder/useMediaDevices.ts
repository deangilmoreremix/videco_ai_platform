import { useCallback, useEffect, useState } from "react";

export interface DeviceOption {
    deviceId: string;
    label: string;
}

export interface MediaDeviceLists {
    cameras: DeviceOption[];
    microphones: DeviceOption[];
    refresh: () => Promise<void>;
}

function toOptions(
    devices: MediaDeviceInfo[],
    kind: MediaDeviceKind,
    fallback: string,
): DeviceOption[] {
    return devices
        .filter((d) => d.kind === kind && d.deviceId)
        .map((d, i) => ({
            deviceId: d.deviceId,
            label: d.label || `${fallback} ${i + 1}`,
        }));
}

/** Lists cameras and microphones; labels appear once permission is granted. */
export function useMediaDevices(): MediaDeviceLists {
    const [cameras, setCameras] = useState<DeviceOption[]>([]);
    const [microphones, setMicrophones] = useState<DeviceOption[]>([]);

    const refresh = useCallback(async () => {
        if (
            typeof navigator === "undefined" ||
            !navigator.mediaDevices?.enumerateDevices
        ) {
            return;
        }
        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            setCameras(toOptions(devices, "videoinput", "Camera"));
            setMicrophones(toOptions(devices, "audioinput", "Microphone"));
        } catch {
            // enumerateDevices can fail in sandboxed iframes; keep lists empty.
        }
    }, []);

    useEffect(() => {
        const md =
            typeof navigator !== "undefined" ? navigator.mediaDevices : null;
        if (!md) return;
        refresh();
        md.addEventListener?.("devicechange", refresh);
        return () => md.removeEventListener?.("devicechange", refresh);
    }, [refresh]);

    return { cameras, microphones, refresh };
}
