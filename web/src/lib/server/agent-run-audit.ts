import type { TextPlanningProtocol } from "@/lib/server/text-planning-runtime";

export const AGENT_PLAN_SCHEMA_VERSION = 2 as const;

export type AgentRunPlannerAudit = {
    schemaVersion: typeof AGENT_PLAN_SCHEMA_VERSION;
    mode: "direct" | "model";
    logicalModelId?: string;
    channelId?: string;
    upstreamModel?: string;
    protocol?: TextPlanningProtocol;
    elapsedMs?: number;
    pointsCost?: number;
    pointsRecordId?: string;
};

export function buildAgentRunPlannerAudit(input: {
    mode: AgentRunPlannerAudit["mode"];
    logicalModelId?: string;
    channelId?: string;
    upstreamModel?: string;
    protocol?: TextPlanningProtocol;
    elapsedMs?: number;
    pointsCost?: number;
    pointsRecordId?: string;
}): AgentRunPlannerAudit {
    return {
        schemaVersion: AGENT_PLAN_SCHEMA_VERSION,
        mode: input.mode,
        ...(input.logicalModelId ? { logicalModelId: input.logicalModelId } : {}),
        ...(input.channelId ? { channelId: input.channelId } : {}),
        ...(input.upstreamModel ? { upstreamModel: input.upstreamModel } : {}),
        ...(input.protocol ? { protocol: input.protocol } : {}),
        ...(Number.isFinite(input.elapsedMs) && input.elapsedMs! >= 0 ? { elapsedMs: input.elapsedMs } : {}),
        ...(Number.isFinite(input.pointsCost) && input.pointsCost! >= 0 ? { pointsCost: input.pointsCost } : {}),
        ...(input.pointsRecordId ? { pointsRecordId: input.pointsRecordId } : {}),
    };
}
