import { describe, expect, it } from "vitest";

import { AGENT_PLAN_SCHEMA_VERSION, buildAgentRunPlannerAudit } from "./agent-run-audit";

describe("Agent Run audit snapshot", () => {
    it("keeps the actual planner route, billing", () => {
        const audit = buildAgentRunPlannerAudit({
            mode: "model",
            logicalModelId: "planner",
            channelId: "planner-backup",
            upstreamModel: "vendor/planner-v2",
            protocol: "chat",
            elapsedMs: 1234,
            pointsCost: 1.25,
            pointsRecordId: "points-plan",
        });

        expect(audit).toEqual({
            schemaVersion: AGENT_PLAN_SCHEMA_VERSION,
            mode: "model",
            logicalModelId: "planner",
            channelId: "planner-backup",
            upstreamModel: "vendor/planner-v2",
            protocol: "chat",
            elapsedMs: 1234,
            pointsCost: 1.25,
            pointsRecordId: "points-plan",
        });
    });
});
