/**
 * Remotion entry point for the server render worker:
 *   bundle({ entryPoint: "src/remotion/index.ts" })
 * Never import this from the Next.js app (registerRoot is global).
 */
import { registerRoot } from "remotion";
import { RemotionRoot } from "./Root";

registerRoot(RemotionRoot);
