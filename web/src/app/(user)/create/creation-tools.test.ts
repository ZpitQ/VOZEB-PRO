import { expect, it } from "vitest";
import { parseExplicitEcommerceReferenceBindings } from "@/lib/server/ecommerce-reference-purpose";
import { creationTools, referenceDraft, hasBody } from "./creation-tools";

const aliases = [
    { assetId: "room", alias: "图片1" },
    { assetId: "product", alias: "图片2" },
    { assetId: "lamp", alias: "图片3" },
];
it("keeps a reversed product and room transfer unambiguous to the planner", () => {
    const draft = referenceDraft(["场景", "商品"]);
    expect(parseExplicitEcommerceReferenceBindings(draft, aliases.slice(0, 2))).toEqual([
        { assetId: "room", alias: "图片1", purposes: ["edit_target"], source: "explicit" },
        { assetId: "product", alias: "图片2", purposes: ["product_identity"], source: "explicit" },
    ]);
});
it("preserves all three roles even when the product is not first", () => {
    expect(parseExplicitEcommerceReferenceBindings(referenceDraft(["构图", "商品", "光线"]), aliases)).toMatchObject([
        { assetId: "room", purposes: ["composition"] },
        { assetId: "product", purposes: ["edit_target"] },
        { assetId: "lamp", purposes: ["lighting"] },
    ]);
});
it("does not count image mentions as a written instruction", () => {
    expect(hasBody("  @图片1 \n @图片2 ")).toBe(false);
    expect(hasBody(" @图片2 仅借光线")).toBe(true);
});

const history = { busy: false, images: 0, results: 2, baseline: true, canUseSingleModel: true };
it("does not assume a baseline or inherit the latest of several results", () => {
    expect(creationTools({ ...history, baseline: false })).toEqual(["选择基准图"]);
    expect(creationTools({ ...history, canUseSingleModel: false })).toEqual(["换角度", "换场景", "局部修改", "保存房间", "选择基准图"]);
});
it("suppresses shortcuts during recovery even with new attachments", () => {
    expect(creationTools({ ...history, images: 2, busy: true })).toEqual([]);
});
