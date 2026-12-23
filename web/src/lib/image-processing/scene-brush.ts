import type { ImageProcessingRectangle, ImageProcessingSize } from "./contracts.ts";

type TextureMode = true | "weave-v2" | "weave-v3";
export function validTextureMode(value: unknown): value is TextureMode {
    return value === true || value === "weave-v2" || value === "weave-v3";
}

export type SceneStroke = { mode: "protect" | "restore"; radius: number; points: [number, number][] };
export type SceneBrush = { version: 1; colorOnly?: true; textureOnly?: TextureMode; strokes: SceneStroke[] };
export type SceneCoverage = { digest: string; colorOnly?: true; textureOnly?: TextureMode; allowedPixels: number };

// Input coordinates are on the source grid, never on the preview grid. Limit work by
// the raster footprint, not just the JSON size: alternating distant points amplify it.
export function validSceneBrush(value: unknown, size: ImageProcessingSize): value is SceneBrush {
    if (
        !value ||
        typeof value !== "object" ||
        !("version" in value) ||
        value.version !== 1 ||
        ("colorOnly" in value ? value.colorOnly !== true || Object.keys(value).length !== 3 : "textureOnly" in value ? !validTextureMode(value.textureOnly) || Object.keys(value).length !== 3 : Object.keys(value).length !== 2) ||
        !("strokes" in value) ||
        !Array.isArray(value.strokes) ||
        !value.strokes.length
    )
        return false;
    let rows = 0;
    for (const stroke of value.strokes) {
        if (
            !stroke ||
            Object.keys(stroke).length !== 3 ||
            (stroke.mode !== "protect" && stroke.mode !== "restore") ||
            !Number.isSafeInteger(stroke.radius) ||
            stroke.radius < 1 ||
            stroke.radius > Math.min(size.width, size.height) ||
            !Array.isArray(stroke.points) ||
            !stroke.points.length
        )
            return false;
        let last: number[] | undefined;
        for (const point of stroke.points) {
            if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isSafeInteger) || point[0] < 0 || point[1] < 0 || point[0] > size.width || point[1] > size.height) return false;
            rows += stroke.radius * 2 + (last ? Math.abs(point[1] - last[1]) : 0);
            if (rows > size.width * size.height) return false;
            last = point;
        }
    }
    return true;
}

// Scan the capsule swept by each stroke segment at pixel centres. The two circular
// caps and the connecting strip give one contiguous interval on each intersecting row.
export function paintSceneStroke(alpha: Uint8Array, region: ImageProcessingRectangle, stroke: SceneStroke) {
    const { radius: r, points } = stroke;
    for (let i = 0; i < points.length; i++) {
        let [ax, ay] = points[Math.max(0, i - 1)];
        let [bx, by] = points[i];
        if (ay > by) {
            [ax, bx] = [bx, ax];
            [ay, by] = [by, ay];
        }
        const dx = bx - ax,
            dy = by - ay,
            length = Math.hypot(dx, dy);
        const shift = length ? (r * dx) / length : 0;
        const bottom = Math.min(by + r, region.y + region.height);
        for (let y = Math.max(ay - r, region.y); y < bottom; y++) {
            const v = y + 0.5;
            let lo = Infinity,
                hi = -Infinity;
            if (Math.abs(v - ay) <= r) {
                const w = Math.sqrt(r * r - (v - ay) ** 2);
                lo = ax - w;
                hi = ax + w;
            }
            if (Math.abs(v - by) <= r) {
                const w = Math.sqrt(r * r - (v - by) ** 2);
                lo = Math.min(lo, bx - w);
                hi = Math.max(hi, bx + w);
            }
            if (dy) {
                const x = ax + ((v - ay) * dx) / dy,
                    w = (r * length) / dy;
                if (v >= ay + shift && v <= by + shift) lo = Math.min(lo, x - w);
                if (v >= ay - shift && v <= by - shift) hi = Math.max(hi, x + w);
            }
            const left = Math.max(0, Math.ceil(lo - region.x - 0.5));
            const right = Math.min(region.width, Math.floor(hi - region.x - 0.5) + 1);
            const row = (y - region.y) * region.width;
            if (right > left) alpha.fill(stroke.mode === "protect" ? 255 : 0, row + left, row + right);
        }
    }
}
export function sceneBrushAlpha(region: ImageProcessingRectangle, brush: SceneBrush) {
    const alpha = new Uint8Array(region.width * region.height);
    for (const stroke of brush.strokes) paintSceneStroke(alpha, region, stroke);
    return alpha;
}
