import { createHash } from "node:crypto";
import sharp from "sharp";

import type { SceneProtectionSnapshot, SceneProtectionEvidence, ImageProcessingSize } from "./contracts.ts";
import { ImageProcessingRejection } from "./errors.ts";
import { sceneCoverage, inside, validPixelRectangle } from "./protection-masks.ts";

export async function validateSceneProtectionBytes(source: Buffer, maskBytes: Buffer, protection: SceneProtectionSnapshot) {
    if (protection.version !== "scene-edit-protection.v1" || protection.selectionSource !== "user_selection" || protection.maskSemantics !== "alpha_zero_edit" || protection.method !== "source_pixels_copy" || protection.sourceDigest !== digest(source))
        reject("局部场景保护来源或语义无效");
    const original = await decodeScenePixels(source);
    if (!sameSize(original.info, protection.sourceSize) || !sameSize(protection.maskSize, protection.sourceSize) || !validPixelRectangle(protection.targetRegion, protection.sourceSize)) reject("源图或蒙版尺寸与保护快照不一致");
    if (protection.targetRegion.width * protection.targetRegion.height === protection.sourceSize.width * protection.sourceSize.height) reject("局部场景保护不能覆盖整图");
    const mask = await decodeScenePixels(maskBytes, protection.sourceSize);
    const r = protection.targetRegion;
    const alpha = protection.coverage && new Uint8Array(r.width * r.height);
    let index = 0;
    for (let y = 0; y < mask.info.height; y++)
        for (let x = 0; x < mask.info.width; x++) {
            const a = mask.data[(y * mask.info.width + x) * 4 + 3];
            if (inside(r, x, y) && alpha) {
                if (a !== 0 && a !== 255) reject("修边蒙版必须是二值蒙版");
                alpha[index++] = a;
            } else if (a !== (inside(r, x, y) ? 0 : 255)) reject("蒙版反向或覆盖了允许区域之外的像素");
        }
    if (alpha) {
        const actual = sceneCoverage(alpha);
        if (!actual.allowedPixels || actual.digest !== protection.coverage?.digest || actual.allowedPixels !== protection.coverage.allowedPixels) reject("修边蒙版与确认记录不一致");
    }
    if (digest(maskBytes) !== protection.maskDigest) reject("蒙版与不可变快照不一致");
    return { ...original, editable: (x: number, y: number) => inside(r, x, y) && (!alpha || alpha[(y - r.y) * r.width + x - r.x] === 0) };
}

export async function compositeSceneEditBytes(
    source: Buffer,
    generated: Buffer,
    mask: Buffer,
    protection: SceneProtectionSnapshot,
    sampleMemory: () => void = () => {},
): Promise<{ bytes: Buffer; finalImage: { format: "png"; hasAlpha: boolean }; evidence: SceneProtectionEvidence }> {
    const original = await validateSceneProtectionBytes(source, mask, protection);
    return compositePreparedScene(generated, { original, protection }, sampleMemory);
}

function chroma(pixels: Buffer, offset: number) {
    const r = pixels[offset],
        g = pixels[offset + 1],
        b = pixels[offset + 2];
    return Math.max(r, g, b) - Math.min(r, g, b);
}

// Shaded linen and a shifted backdrop can have overlapping RGB deltas but distinct chroma.
function surfaceDeltas(original: Awaited<ReturnType<typeof validateSceneProtectionBytes>>, pixels: Buffer, protection: SceneProtectionSnapshot) {
    const histograms = [new Uint32Array(511), new Uint32Array(511), new Uint32Array(511)];
    if (protection.coverage?.textureOnly === "weave-v3") histograms.push(new Uint32Array(511));
    const r = protection.targetRegion;
    let count = 0;
    for (let y = r.y; y < r.y + r.height; y++)
        for (let x = r.x; x < r.x + r.width; x++) {
            if (!original.editable(x, y)) continue;
            const offset = (y * protection.sourceSize.width + x) * 4;
            for (let c = 0; c < 3; c++) histograms[c][255 + pixels[offset + c] - original.data[offset + c]]++;
            if (histograms[3]) histograms[3][255 + chroma(pixels, offset)]++;
            count++;
        }
    return histograms.map((histogram) => {
        const quantile = (fraction: number) => {
            let cumulative = 0;
            return histogram.findIndex((frequency) => (cumulative += frequency) >= count * fraction) - 255;
        };
        // Tukey fences distinguish displaced hardware from ordinary weave variation.
        const lower = quantile(0.25);
        const upper = quantile(0.75);
        const margin = 1.5 * (upper - lower);
        return { median: quantile(0.5), min: lower - margin, max: upper + margin };
    });
}

// Smoothstep on each axis keeps the rectangular interior editable without a hard seam at its edges.
function wallBlend(distance: number) {
    const t = distance * distance;
    return (1 - t) ** 2 * (1 + 2 * t);
}

export async function compositePreparedScene(
    generated: Buffer,
    context: { original: Awaited<ReturnType<typeof validateSceneProtectionBytes>>; protection: SceneProtectionSnapshot },
    sampleMemory: () => void,
): Promise<{ bytes: Buffer; finalImage: { format: "png"; hasAlpha: boolean }; evidence: SceneProtectionEvidence }> {
    const { original, protection } = context;
    sampleMemory();
    const sourceSize = protection.sourceSize;
    const { pixels, nativeSize, normalization } = await mapSceneCandidate(generated, sourceSize);
    sampleMemory();
    const texture = protection.coverage?.textureOnly;
    const shift = texture || protection.coverage?.colorOnly ? surfaceDeltas(original, pixels, protection) : undefined;
    const r = protection.targetRegion;
    // Blend only rectangular wall recoloring. Brush strokes and object replacements retain their exact footprint.
    const wallColor = !protection.coverage && /(?:墙面|墙壁|背景墙)(?:的)?(?:颜色)?(?:改成|改为|换成|调成|变成)(?:[^，,。；;\n]*色|[深浅冷暖]?[黑白灰红黄蓝绿紫橙粉](?=[，,。；;\s]|$))/u.test(protection.semantics[0]);
    const isFabric = (offset: number) => {
        if (!shift || !texture || pixels[offset + 3] !== original.data[offset + 3]) return false;
        for (let c = 0; c < 3; c++) {
            const delta = pixels[offset + c] - original.data[offset + c];
            if (delta < shift[c].min || delta > shift[c].max) return false;
        }
        if (!shift[3]) return true;
        const spread = chroma(pixels, offset);
        return spread >= shift[3].min && spread <= shift[3].max;
    };
    // Sample a translated patch rather than painting a flat silhouette over shifted hardware.
    // Mark replacements so they can never become donors later in the same pass.
    const filled = typeof texture === "string" ? new Uint8Array(r.width * r.height) : undefined;
    const donor = (x: number, y: number) => {
        if (!filled || !original.editable(x, y) || filled[(y - r.y) * r.width + x - r.x]) return -1;
        const offset = (y * sourceSize.width + x) * 4;
        return isFabric(offset) ? offset : -1;
    };
    let outsidePixels = 0;
    let mappedOutsideChangedPixels = 0;
    for (let y = 0; y < sourceSize.height; y++)
        for (let x = 0; x < sourceSize.width; x++) {
            const offset = (y * sourceSize.width + x) * 4;
            if (original.editable(x, y)) {
                if (wallColor && r.width >= 4 && r.height >= 4) {
                    const dx = (2 * (x - r.x) + 1 - r.width) / (r.width - 1);
                    const dy = (2 * (y - r.y) + 1 - r.height) / (r.height - 1);
                    const weight = wallBlend(dx) * wallBlend(dy);
                    for (let c = 0; c < 3; c++) pixels[offset + c] = Math.round(original.data[offset + c] + weight * (pixels[offset + c] - original.data[offset + c]));
                    pixels[offset + 3] = original.data[offset + 3];
                }
                if (shift) {
                    if (!isFabric(offset)) {
                        let sample = -1;
                        if (filled) {
                            filled[(y - r.y) * r.width + x - r.x] = 1;
                            sample = donor(r.x + ((x - r.x + Math.floor(r.width / 2)) % r.width), y);
                            if (sample < 0) sample = donor(x, r.y + ((y - r.y + Math.floor(r.height / 2)) % r.height));
                        }
                        for (let c = 0; c < 3; c++) {
                            const delta = sample < 0 ? shift[c].median : pixels[sample + c] - original.data[sample + c];
                            pixels[offset + c] = Math.max(0, Math.min(255, original.data[offset + c] + delta));
                        }
                    }
                    pixels[offset + 3] = original.data[offset + 3];
                }
                continue;
            }
            outsidePixels++;
            const originalPixel = original.data.readUInt32LE(offset);
            if (pixels.readUInt32LE(offset) !== originalPixel) mappedOutsideChangedPixels++;
            pixels.writeUInt32LE(originalPixel, offset);
        }
    const bytes = await sharp(pixels, { raw: { ...sourceSize, channels: 4 } })
        .png()
        .toBuffer();
    sampleMemory();
    const persisted = await decodeScenePixels(bytes);
    let hasAlpha = false;
    sampleMemory();
    for (let y = 0; y < sourceSize.height; y++)
        for (let x = 0; x < sourceSize.width; x++) {
            const offset = (y * sourceSize.width + x) * 4;
            if (persisted.data[offset + 3] !== 255) hasAlpha = true;
            if (original.editable(x, y)) continue;
            if (persisted.data.readUInt32LE(offset) !== original.data.readUInt32LE(offset)) reject("选区外像素保护验证失败");
        }
    return {
        bytes,
        finalImage: { format: "png", hasAlpha },
        evidence: {
            ...structuredClone(protection),
            nativeSize,
            normalization,
            nativeDigest: digest(generated),
            compositeDigest: digest(bytes),
            outsidePixels,
            mappedOutsideChangedPixels,
            ...(normalization === "none" ? { nativeOutsideChangedPixels: mappedOutsideChangedPixels } : {}),
            compositeOutsideChangedPixels: 0,
        },
    };
}

async function mapSceneCandidate(generated: Buffer, sourceSize: ImageProcessingSize) {
    const native = await decodeScenePixels(generated);
    const nativeSize = { width: native.info.width, height: native.info.height };
    const cross = BigInt(nativeSize.width) * BigInt(sourceSize.height) - BigInt(nativeSize.height) * BigInt(sourceSize.width);
    // Both half-up rounded edges must admit the same scale; equality has no common scale.
    if (BigInt(2) * (cross < BigInt(0) ? -cross : cross) >= BigInt(sourceSize.width) + BigInt(sourceSize.height))
        reject(`局部编辑上游原生画幅比例与源图不一致，禁止拉伸或裁切（源图 ${sourceSize.width}x${sourceSize.height}，原生 ${nativeSize.width}x${nativeSize.height}）`);
    const normalization = sameSize(nativeSize, sourceSize) ? ("none" as const) : cross === BigInt(0) ? ("uniform_scale" as const) : ("pixel_grid_scale" as const);
    const pixels =
        normalization === "none"
            ? native.data
            : await sharp(native.data, { raw: { ...nativeSize, channels: 4 } })
                  .resize(sourceSize.width, sourceSize.height, { fit: "fill" })
                  .raw()
                  .toBuffer();
    return { pixels, nativeSize, normalization };
}

export async function decodeScenePixels(bytes: Buffer, expectedMaskSize?: ImageProcessingSize) {
    try {
        const image = sharp(bytes);
        if (expectedMaskSize) {
            const metadata = await image.metadata();
            const rotated = metadata.orientation !== undefined && metadata.orientation >= 5 && metadata.orientation <= 8;
            const width = rotated ? metadata.height : metadata.width;
            const height = rotated ? metadata.width : metadata.height;
            if (width !== expectedMaskSize.width || height !== expectedMaskSize.height) reject("蒙版尺寸必须与源图一致");
        }
        return await image.rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    } catch (error) {
        if (error instanceof ImageProcessingRejection) throw error;
        throw new ImageProcessingRejection("scene_protection_rejected", error instanceof Error ? error.message : "场景图片无法解码", { cause: error });
    }
}

function sameSize(value: ImageProcessingSize, expected: ImageProcessingSize) {
    return value.width === expected.width && value.height === expected.height;
}
function digest(bytes: Buffer) {
    return createHash("sha256").update(bytes).digest("hex");
}
function reject(message: string): never {
    throw new ImageProcessingRejection("scene_protection_rejected", message);
}
