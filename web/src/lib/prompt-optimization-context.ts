import { CREATIVE_IMAGE_REFERENCE_LIMIT } from "@/lib/creative-upload";
import type { CreativeGenerationPreferences } from "@/lib/creative-runtime-contract";

export type OptimizationContext = {
    tool?: string;
    references: string[];
    continuation: boolean;
    strictMask: boolean;
    hasSelection?: boolean;
    image?: CreativeGenerationPreferences["image"];
};
const tools = new Set(["商品主图", "场景图", "详情特写", "营销海报", "换场景", "白底图", "细节特写", "局部修改", "多角度拍摄", "换角度", "商品融入场景", "参考风格", "参考构图", "多角度参考", "套用房间"]);
const purposes = new Set(["商品", "场景", "构图", "风格", "光线", "商品身份", "未指定", "基准图"]);

// Never forward an attachment object, a URL or arbitrary client instructions as metadata.
export function optimizationContext(input: unknown): OptimizationContext | undefined {
    if (!input || typeof input !== "object") return;
    const tool = "tool" in input && typeof input.tool === "string" && tools.has(input.tool) ? input.tool : undefined;
    const references = "references" in input && Array.isArray(input.references) ? input.references.slice(0, CREATIVE_IMAGE_REFERENCE_LIMIT).map((role: unknown) => (typeof role === "string" && purposes.has(role) ? role : "未指定")) : [];
    const image = "image" in input && input.image && typeof input.image === "object" ? input.image : {};
    const count = "count" in image && typeof image.count === "number" && Number.isSafeInteger(image.count) && image.count > 0 ? image.count : undefined;
    const size = "size" in image && typeof image.size === "string" && /^\d{1,5}[:x×]\d{1,5}$/i.test(image.size) ? image.size : undefined;
    const quality = "quality" in image && typeof image.quality === "string" && /^(low|medium|high|standard|hd|[124]k)$/i.test(image.quality) ? image.quality : undefined;
    return {
        tool,
        references,
        hasSelection: "hasSelection" in input && input.hasSelection === true,
        continuation: "continuation" in input && input.continuation === true,
        strictMask: "strictMask" in input && input.strictMask === true,
        image: { size, count, quality },
    };
}
