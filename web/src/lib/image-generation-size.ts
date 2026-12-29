import { closestImageAspectRatio, parseImageDimensions } from "./image-size";
import { GenerationSubmissionSafeFailure } from "./server/generation-submission-error";
import { ecommerceCanvasSize, matchesEcommerceCanvasDimensions, validateEcommerceDimensions, type EcommerceCanvasConstraint } from "./server/ecommerce-edit-plan";

export const QUALITY_BASE: Record<string, number> = {
    low: 1024,
    medium: 2048,
    high: 2880,
    standard: 1024,
    hd: 2048,
};
export const QUALITY_ALIASES: Record<string, string> = {
    "1k": "low",
    "2k": "medium",
    "4k": "high",
};
export const DEFAULT_IMAGE_SHORT_SIDE = 1024;
export const IMAGE_SIZE_STEP = 16;
export const IMAGE_MIN_PIXELS = 655360;

export function normalizeQuality(quality: string) {
    const value = quality.trim().toLowerCase();
    const normalized = QUALITY_ALIASES[value] || value;
    return QUALITY_BASE[normalized] ? normalized : undefined;
}

function targetImagePixels(width: number, height: number, quality: string | undefined) {
    const base = quality ? QUALITY_BASE[quality] : undefined;
    return base ? base * base : DEFAULT_IMAGE_SHORT_SIDE * DEFAULT_IMAGE_SHORT_SIDE * (Math.max(width, height) / Math.min(width, height));
}

export function resolveEcommerceCanvasRequestSize(canvas: EcommerceCanvasConstraint | undefined, quality: string | undefined, configuredSize: string, model?: string): string | undefined {
    if (!canvas) return resolveRequestSize(quality, configuredSize, model);
    validateEcommerceDimensions(canvas.size);
    if (canvas.mode === "exact") return ecommerceCanvasSize(canvas);
    const ratio = ecommerceCanvasSize(canvas);
    const { width, height } = parseImageRatio(ratio);
    const targetPixels = targetImagePixels(width, height, quality);
    if (usesGptImageGrid(model)) return gridSize(width, height, targetPixels);
    const scale = Math.sqrt(targetPixels / (width * height));
    const pixels = { width: Math.round(width * scale), height: Math.round(height * scale) };
    const integerScale = Math.max(1, Math.round(scale));
    const size = scale < 1 && pixels.width > 0 && pixels.height > 0 && pixels.width < width && pixels.height < height ? pixels : { width: width * integerScale, height: height * integerScale };
    validateEcommerceDimensions(size);
    return `${size.width}x${size.height}`;
}

export function assertFixedImageSize(model: string, size: string) {
    const dimensions = parseImageDimensions(size);
    if (usesGptImageGrid(model) && dimensions && !legalGridSize(dimensions.width, dimensions.height)) {
        throw new GenerationSubmissionSafeFailure("当前模型无法保持指定尺寸，请调整输出尺寸或选择按比例生成。");
    }
}

function usesGptImageGrid(model?: string) {
    return /^gpt-image-2(?:\.[56])?(?:-|$)/i.test(model || "");
}

const GPT_MAX_PIXELS = 8_294_400;
const GPT_MAX_EDGE = 3840;

function legalGridSize(width: number, height: number) {
    const long = Math.max(width, height);
    return width % IMAGE_SIZE_STEP === 0 && height % IMAGE_SIZE_STEP === 0 && long <= GPT_MAX_EDGE && long <= 3 * Math.min(width, height) && width * height >= IMAGE_MIN_PIXELS && width * height <= GPT_MAX_PIXELS;
}

// An exact reduced ratio requires a common multiplier divisible by the grid step.
function findGridSize(width: number, height: number, target: number) {
    let best = "";
    let distance = Infinity;
    for (let k = IMAGE_SIZE_STEP; k * Math.max(width, height) <= GPT_MAX_EDGE; k += IMAGE_SIZE_STEP) {
        const w = width * k;
        const h = height * k;
        const delta = Math.abs(w * h - target);
        if (legalGridSize(w, h) && delta < distance) {
            best = `${w}x${h}`;
            distance = delta;
        }
    }
    // Large coprime source dimensions can only be reduced using the canvas rounding contract.
    if (!best && target < width * height && Math.max(width, height) <= 3 * Math.min(width, height)) {
        const canvas = { mode: "ratio", size: { width, height }, source: "baseline", allowReframe: false } as const;
        for (let w = IMAGE_SIZE_STEP; w < width && w <= GPT_MAX_EDGE; w += IMAGE_SIZE_STEP) {
            const h = Math.round((w * height) / width / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
            const delta = Math.abs(w * h - target);
            if (delta < distance && legalGridSize(w, h) && matchesEcommerceCanvasDimensions(canvas, { width: w, height: h })) {
                best = `${w}x${h}`;
                distance = delta;
            }
        }
    }
    return best;
}

function gridSize(width: number, height: number, target: number) {
    const best = findGridSize(width, height, target);
    if (!best) throw new GenerationSubmissionSafeFailure("当前模型无法按原比例输出这张图，请调整画布比例后再生成。");
    return best;
}

// Adapt only an inherited aspect before the plan, prompt and provider request are frozen.
export function fitAutoCanvasToModel(canvas: EcommerceCanvasConstraint, quality: string | undefined, model: string): EcommerceCanvasConstraint {
    if (canvas.source !== "baseline" || canvas.mode !== "ratio" || !usesGptImageGrid(model)) return canvas;
    const ratio = ecommerceCanvasSize(canvas);
    const { width, height } = parseImageRatio(ratio);
    if (Math.max(width, height) > 3 * Math.min(width, height)) return canvas;
    const normalized = normalizeQuality(quality || "");
    if (findGridSize(width, height, targetImagePixels(width, height, normalized))) return canvas;
    const size = parseImageDimensions(resolveSize(normalized, ratio, model))!;
    return { ...canvas, size };
}

export function resolveRequestSize(quality: string | undefined, size: string, model?: string) {
    try {
        const value = size.trim();
        if (!value || value.toLowerCase() === "auto") return undefined;
        const dimensions = parseImageDimensions(value);
        if (dimensions) {
            validateImageDimensions(dimensions.width, dimensions.height);
            if (usesGptImageGrid(model) && !legalGridSize(dimensions.width, dimensions.height)) {
                const ratio = ecommerceCanvasSize({ mode: "ratio", size: dimensions, source: "explicit_size", allowReframe: false });
                const { width, height } = parseImageRatio(ratio);
                return gridSize(width, height, dimensions.width * dimensions.height);
            }
            return upstreamImageSize(dimensions.width, dimensions.height);
        }
        if (value.includes(":")) return resolveSize(quality, value, model);
        throw new Error("图片尺寸格式不支持，请使用 auto、9:16 或 1024x1024");
    } catch (error) {
        if (error instanceof GenerationSubmissionSafeFailure) throw error;
        if (error instanceof GenerationSubmissionSafeFailure) throw error;
        throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "图片尺寸参数无效");
    }
}

export function resolveResultSize(quality: string | undefined, size: string, model?: string) {
    const value = size.trim();
    const dimensions = parseImageDimensions(value);
    if (dimensions) {
        validateImageDimensions(dimensions.width, dimensions.height);
        return `${dimensions.width}x${dimensions.height}`;
    }
    const qualityValue = String(quality || "")
        .trim()
        .toLowerCase();
    const normalizedQuality = QUALITY_ALIASES[qualityValue] || qualityValue;
    return resolveRequestSize(QUALITY_BASE[normalizedQuality] ? normalizedQuality : undefined, value, model);
}

export function imageRequestAspectRatio(size: string) {
    const value = size.trim();
    if (value.toLowerCase() === "auto") return undefined;
    if (/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(value)) return value;
    const dimensions = parseImageDimensions(value);
    return dimensions ? closestImageAspectRatio(dimensions.width, dimensions.height) : undefined;
}

export function resolveSize(quality: string | undefined, ratio: string, model?: string): string {
    const parsedRatio = parseImageRatio(ratio);
    const basePixels = quality ? QUALITY_BASE[quality] : undefined;
    const isLandscape = parsedRatio.width >= parsedRatio.height;
    const longRatio = isLandscape ? parsedRatio.width / parsedRatio.height : parsedRatio.height / parsedRatio.width;
    let longSide: number;
    let shortSide: number;
    if (basePixels) {
        const targetPixels = basePixels * basePixels;
        const longSideRaw = Math.sqrt(targetPixels * longRatio);
        longSide = Math.floor(longSideRaw / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
        shortSide = Math.round(longSide / longRatio / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    } else {
        shortSide = DEFAULT_IMAGE_SHORT_SIDE;
        longSide = Math.round((shortSide * longRatio) / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    }
    if (usesGptImageGrid(model) && !legalGridSize(longSide, shortSide)) {
        if (longRatio > 3) throw new GenerationSubmissionSafeFailure("当前模型要求长边不超过短边的 3 倍，请调整画布比例。");
        longSide = Math.min(longSide, GPT_MAX_EDGE);
        shortSide = Math.round(longSide / longRatio / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
        if (longSide * shortSide > GPT_MAX_PIXELS) shortSide -= IMAGE_SIZE_STEP;
        if (!legalGridSize(longSide, shortSide)) throw new GenerationSubmissionSafeFailure("当前模型无法按所选比例生成，请调整画布比例。");
    }
    const width = isLandscape ? longSide : shortSide;
    const height = isLandscape ? shortSide : longSide;
    validateImageSize(width, height);
    return `${width}x${height}`;
}

export function parseImageRatio(value: string) {
    const parts = value.split(":");
    if (parts.length !== 2) throw new Error("图片尺寸格式不支持，请使用 auto、9:16 或 1024x1024");
    const width = Number(parts[0]);
    const height = Number(parts[1]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw new Error("图片比例必须是正数，例如 9:16");
    return { width, height };
}

export { parseImageDimensions };

export function validateImageSize(width: number, height: number) {
    validateImageDimensions(width, height);
}

function validateImageDimensions(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("图片尺寸必须是正整数，例如 1024x1024");
}

function upstreamImageSize(width: number, height: number) {
    if (width * height >= IMAGE_MIN_PIXELS) return `${width}x${height}`;
    const scale = Math.sqrt(IMAGE_MIN_PIXELS / (width * height));
    const align = (value: number) => Math.ceil(value / IMAGE_SIZE_STEP) * IMAGE_SIZE_STEP;
    const shortSide = align(Math.min(width, height) * scale);
    const upstreamWidth = width <= height ? shortSide : align(shortSide * (width / height));
    const upstreamHeight = height <= width ? shortSide : align(shortSide * (height / width));
    validateImageSize(upstreamWidth, upstreamHeight);
    return `${upstreamWidth}x${upstreamHeight}`;
}
