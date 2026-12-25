"use client";

import { useMemo } from "react";

import type { CreativeAgentModelOption } from "@/components/agent/creative-agent-controls";
import { modelOptionLabel, selectableModelsByCapability, type AiConfig, useConfigStore } from "@/stores/use-config-store";
import { creativeModelProfileForLogicalModel } from "@/lib/creative-model-capabilities";

export function useCreativeAgentModels(capabilities: CreativeAgentModelOption["capability"][] = ["image", "video", "audio"]) {
    const config = useConfigStore((state) => state.config);
    const capabilityKey = capabilities.join(",");
    return useMemo(() => creativeAgentModelsFromConfig(config, capabilityKey.split(",") as CreativeAgentModelOption["capability"][]), [capabilityKey, config]);
}

export function creativeAgentModelsFromConfig(config: AiConfig, capabilities: CreativeAgentModelOption["capability"][] = ["image", "video", "audio"]) {
    return Array.from(new Set(capabilities)).flatMap((capability) =>
        selectableModelsByCapability(config, capability).map((id) => {
            const capabilityProfile = creativeModelProfileForLogicalModel(config.logicalModels.find((model) => model.id.toLowerCase() === id.toLowerCase()));
            return { id, name: modelOptionLabel(config, id), capability, ...(capabilityProfile ? { capabilityProfile } : {}) };
        }),
    );
}
