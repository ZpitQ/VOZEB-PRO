import { extractImageSizeFromPrompt } from "@/lib/image-size";

export function agentRequirementAcknowledgement(prompt: string, hasReferences = false) {
    const normalized = prompt.trim();
    const size = extractImageSizeFromPrompt(normalized);
    const kind = /(?:视频|短片|动画|运镜|图生视频)/u.test(normalized) ? "视频" : /(?:图片|图像|海报|封面|主视觉|生图|照片)/u.test(normalized) ? "图片" : /(?:音频|配音|声音|旁白|语音)/u.test(normalized) ? "音频" : "创作需求";
    if (hasReferences) return `收到，我会根据当前参考素材完成这次${kind}。`;
    if (size && kind === "图片") return `收到，我会按 ${size} 尺寸完成这次图片创作。`;
    return `收到，我会按你的要求处理这次${kind}。`;
}
