import type { LogicalModel, SystemModelChannel } from "@/lib/auth/store";
import { channelConnectionReady, resolveChannelModelConfig } from "@/lib/channel-protocol-registry";
import { ecommerceReferenceSupport, resolveImageStrategy } from "@/lib/ecommerce-image-family";
import { resolveLogicalModelCapabilityProfile } from "@/lib/model-routing-config";

const sources = { manual: "手动指定", upstream: "上游名称", logical: "逻辑名称", protocol: "协议推断，建议确认" };

export function EcommerceFamilyPreview({ model, channels }: { model: LogicalModel; channels: SystemModelChannel[] }) {
    const rows = model.bindings.map((binding) => {
        const channel = channels.find((item) => item.id === binding.channelId);
        if (!channel) return { id: binding.id, text: "绑定渠道不存在" };
        const format = resolveChannelModelConfig(channel.advancedConfig, binding.upstreamModel)?.apiFormat || channel.apiFormat;
        const strategy = resolveImageStrategy(model, binding.upstreamModel, format);
        const inferred = resolveImageStrategy(undefined, binding.upstreamModel, format);
        const conflict = strategy.source === "manual" && inferred.source === "upstream" && strategy.family !== inferred.family;
        const limit = resolveLogicalModelCapabilityProfile(binding, "image", channel, binding.upstreamModel)?.maxReferenceImages;
        const available = model.enabled && binding.enabled && channel.enabled && channelConnectionReady(channel);
        const support = ecommerceReferenceSupport(model, channel, binding.upstreamModel);
        const status = !available ? "不可用" : support === false ? "配置不支持参考图" : `${support ? "配置支持参考图" : "参考图能力未确认"}${limit ? `，最多 ${limit} 张` : "，上限未确认"}`;
        return { id: binding.id, family: strategy.family, text: `${channel.name} / ${binding.upstreamModel} · ${strategy.family === "gpt" ? "GPT Image" : "Nano Banana"}（${sources[strategy.source]}${conflict ? "，与上游名称不一致" : ""}） · ${status}` };
    });
    return (
        <div className="mt-1 space-y-1 break-words text-xs text-stone-500 dark:text-stone-400">
            {rows.map((row) => (
                <div key={row.id}>{row.text}</div>
            ))}
            {!rows.length ? "无可用绑定" : null}
            {new Set(rows.flatMap((row) => (row.family ? [row.family] : []))).size > 1 ? <div>各绑定识别结果不同，请核对模型别名。</div> : null}
        </div>
    );
}
