import type { AuthSettings } from "@/lib/auth/store";
import { isCreativeAutoValue } from "@/lib/creative-runtime-contract";
import { closestImageAspectRatio, extractImageOrientationFromPrompt, imageSizeMatchesOrientation, normalizeImageSizeValue, parseImageDimensions } from "@/lib/image-size";
import type { AgentRun, AgentRunTask } from "@/lib/server/agent-run-store";
export function resolveAgentTaskRatio(input: {
    type: AgentRunTask["type"];
    requestPrompt?: string;
    requestedImageSize?: string;
    configuredImageSize?: string;
    configuredSizeExplicit?: boolean;
    plannedRatio?: string;
    defaultSize?: string;
    globalSize?: string;
    reference?: { type: AgentRunTask["type"]; width?: number; height?: number };
}) {
    if (input.type !== "image" && input.type !== "video") return input.plannedRatio?.trim() || input.defaultSize?.trim() || input.globalSize?.trim() || undefined;
    const explicitValue = normalizeImageSizeValue(input.requestedImageSize);
    const configuredValue = normalizeImageSizeValue(input.configuredImageSize);
    const smart = isCreativeAutoValue(explicitValue) || isCreativeAutoValue(configuredValue);
    const explicit = isCreativeAutoValue(explicitValue) ? "" : explicitValue;
    const configured = isCreativeAutoValue(configuredValue) ? "" : configuredValue;
    const custom = parseImageDimensions(configured) ? configured : "";
    const configuredFixed = configured && !isCreativeAutoValue(configured) && !custom ? configured : "";
    const reference = input.reference?.type === "image" ? closestImageAspectRatio(input.reference.width, input.reference.height) : "";
    const planned = normalizeImageSizeValue(input.plannedRatio);
    const requestedOrientation = extractImageOrientationFromPrompt(input.requestPrompt || "");
    if (requestedOrientation) {
        const directed = [custom, planned, configured, reference].find((value) => value && !isCreativeAutoValue(value) && imageSizeMatchesOrientation(value, requestedOrientation));
        return explicit || directed || "auto";
    }
    const fallback = smart ? "auto" : normalizeImageSizeValue(input.defaultSize) || normalizeImageSizeValue(input.globalSize) || "auto";
    return explicit || custom || (input.configuredSizeExplicit === true ? configuredFixed : "") || reference || (input.configuredSizeExplicit !== true ? configuredFixed : "") || (isCreativeAutoValue(planned) ? "" : planned) || fallback;
}

export function prepareFailedAgentTaskRetry(run: AgentRun, task: AgentRunTask, settings: AuthSettings) {
    return {
        ...task,
        ratio: resolveAgentTaskRatio({
            type: task.type,
            requestPrompt: run.prompt,
            requestedImageSize: run.requestedImageSize,
            configuredSizeExplicit: false,
            plannedRatio: task.ratio,
            globalSize: settings.generationDefaults.imageSize,
        }),
    };
}
