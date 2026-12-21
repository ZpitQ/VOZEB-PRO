import { expect, it } from "vitest";
import { normalizeCreativeRunRequest } from "./creative-runtime-contract";
import { requiredImages, roomPrompt, seriesPrompt, seriesViews } from "./ecommerce-tools";
import { parseExplicitEcommerceReferenceBindings } from "./server/ecommerce-reference-purpose";
const room = { clientRequestId: "r1", surface: "chat", conversationId: "c", skillIds: ["ecommerce-image"], assetIds: ["new", "room"], preferences: { mode: "image" }, roomAssetId: "room", prompt: roomPrompt("保持原机位", "减少摆件") };
it("换品房间必须仍为第二张且只有一个新商品", () => {
    expect(() => normalizeCreativeRunRequest({ ...room, assetIds: ["room", "new"] })).toThrow("重新选择");
});
it("套用房间能解析本轮商品与房间的用途", () => {
    expect(
        parseExplicitEcommerceReferenceBindings(normalizeCreativeRunRequest(room).prompt, [
            { assetId: "new", alias: "图片1" },
            { assetId: "room", alias: "图片2" },
        ]),
    ).toMatchObject([
        { assetId: "room", purposes: ["edit_target"] },
        { assetId: "new", purposes: ["product_identity"] },
    ]);
});
it("常用指令缺图按最大图号提示", () => {
    expect(requiredImages("用@图片2替换图一的椅子")).toBe(2);
});
it("系列细节特写仅引用第一张", () => {
    expect(requiredImages(seriesPrompt("细节特写"))).toBe(1);
});
it.each(seriesViews)("系列图 %s 明确绑定本轮唯一修改目标", (view) => {
    expect(parseExplicitEcommerceReferenceBindings(seriesPrompt(view), [{ assetId: "base", alias: "图片1" }])).toMatchObject([{ assetId: "base", purposes: ["edit_target"] }]);
});
