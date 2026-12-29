import { expect, it } from "vitest";
import { fitAutoCanvasToModel, assertFixedImageSize, resolveEcommerceCanvasRequestSize, resolveRequestSize, resolveResultSize } from "./image-generation-size";

const model = "gpt-image-2.6-sunburst";
const canvas = { mode: "ratio", size: { width: 1900, height: 1600 }, source: "baseline", allowReframe: false } as const;

it.each([
    ["low", "1216x1024"],
    ["medium", "2128x1792"],
    ["high", "3040x2560"],
])("preserves the product canvas on the GPT Image grid at %s", (quality, expected) => {
    expect(resolveEcommerceCanvasRequestSize(canvas, quality, "19:16", model)).toBe(expected);
});

it.each([
    ["3:1", "3840x1280"],
    ["9:16", "2160x3840"],
    ["1024x640", "1024x640"],
    ["3840x2160", "3840x2160"],
    ["400x600", "672x1008"],
    ["5000x5000", "2880x2880"],
    ["auto", undefined],
])("fits ordinary GPT Image request %s within provider limits", (size, expected) => {
    expect(resolveRequestSize("high", size, model)).toBe(expected);
});

it("retains the requested delivery dimensions for a resized image", () => {
    expect(resolveResultSize("high", "400x600", model)).toBe("400x600");
});

it("keeps non-GPT custom provider dimensions", () => {
    expect(resolveRequestSize("high", "5000x5000", "nano-banana-2")).toBe("5000x5000");
});

it("rejects impossible frozen proportions before submission", () => {
    expect(() => resolveEcommerceCanvasRequestSize({ ...canvas, size: { width: 1901, height: 1600 } }, "high", "auto", model)).toThrow("原比例");
});

it("rejects an unsupported panorama", () => {
    expect(() => resolveRequestSize("high", "4:1", model)).toThrow("3 倍");
});

it("rejects an unaligned fixed mask canvas", () => {
    expect(() => assertFixedImageSize(model, "1900x1600")).toThrow("保持指定尺寸");
});

it("keeps large coprime product references within the existing canvas rounding tolerance", () => {
    expect(resolveEcommerceCanvasRequestSize({ ...canvas, size: { width: 7997, height: 5334 } }, "high", "auto", model)).toBe("2496x1664");
});

it("chooses a legal grid before freezing an otherwise impossible AUTO ratio", () => {
    const source = { ...canvas, size: { width: 1901, height: 1600 } };
    const fitted = fitAutoCanvasToModel(source, "high", model);
    expect(fitted.size).toEqual({ width: 3136, height: 2640 });
    expect(resolveEcommerceCanvasRequestSize(fitted, "high", "auto", model)).toBe("3136x2640");
    expect(fitAutoCanvasToModel(source, "high", "gemini-nano-banana-3")).toEqual(source);
    expect(fitAutoCanvasToModel({ ...source, source: "user_text" }, "high", model).size).toEqual(source.size);
    expect(fitAutoCanvasToModel(canvas, "high", model)).toEqual(canvas);
});
