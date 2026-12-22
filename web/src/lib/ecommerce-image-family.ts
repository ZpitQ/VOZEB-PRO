import { resolveChannelModelConfig } from "./channel-protocol-registry";
import type { ApiCallFormat, LogicalModel, SystemModelChannel } from "./auth/store-types";

type Family = NonNullable<LogicalModel["imageFamily"]>;
export type ImageStrategy = { family: Family; source: "manual" | "upstream" | "logical" | "protocol" };

function namedFamily(value: string) {
    const name = value.toLowerCase().replace(/[\s_]+/g, "-");
    const gpt = /(?:^|[^a-z0-9])gpt-image(?:$|[^a-z0-9])/.test(name);
    const banana = /(?:^|[^a-z0-9])(?:nano-banana|gemini-(?:[a-z0-9.]+-)*image)(?:$|[^a-z0-9])/.test(name);
    if (gpt === banana) return undefined;
    return gpt ? "gpt" : "banana";
}

export function resolveImageStrategy(model: Pick<LogicalModel, "name" | "imageFamily"> | undefined, upstream: string, format: ApiCallFormat): ImageStrategy {
    if (model?.imageFamily) return { family: model.imageFamily, source: "manual" };
    const family = namedFamily(upstream);
    if (family) return { family, source: "upstream" };
    const logical = model && namedFamily(model.name);
    if (logical) return { family: logical, source: "logical" };
    return { family: format === "gemini" ? "banana" : "gpt", source: "protocol" };
}

// Legacy channel defaults conflate unset and false. Only an explicit binding or model rule is authoritative here.
export function ecommerceReferenceSupport(model: LogicalModel | undefined, channel: SystemModelChannel, upstream: string) {
    const binding = model?.bindings.find((item) => item.enabled && item.channelId === channel.id && item.upstreamModel === upstream);
    return binding?.capabilityProfile?.supportsReferenceImage ?? resolveChannelModelConfig(channel.advancedConfig, upstream)?.supportsReferenceImage;
}
