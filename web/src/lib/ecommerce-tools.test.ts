import { expect, it } from "vitest";
import { normalizeCreativeRunRequest } from "./creative-runtime-contract";
import { requestedImageCount, strictMaskIntent, requiredImages, roomPrompt, seriesPrompt, seriesViews } from "./ecommerce-tools";
import { parseExplicitEcommerceReferenceBindings } from "./server/ecommerce-reference-purpose";
const room = { clientRequestId: "r1", surface: "chat", conversationId: "c", assetIds: ["new", "room"], preferences: { mode: "image" }, roomAssetId: "room", prompt: roomPrompt("保持原机位", "减少摆件") };
it("换品房间必须仍为第二张且只有一个新商品", () => {
    expect(() => normalizeCreativeRunRequest({ ...room, assetIds: ["room", "new"] })).toThrow("重新选择");
});
it("旧版房间请求包含工具选择时要求刷新", () => {
    expect(() => normalizeCreativeRunRequest({ ...room, skillIds: ["ecommerce-image"] })).toThrow("刷新");
});
it.each([{ conversationId: "" }, { preferences: { mode: "video" } }, { assetIds: ["new", "room", "extra"] }, { roomAssetId: "other" }])("拒绝失效房间契约 %j", (patch) => {
    expect(() => normalizeCreativeRunRequest({ ...room, ...patch })).toThrow("重新选择");
});
it("不选 Skill 也能解析本轮商品与房间的用途", () => {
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

it.each([
    ["只生成一张。", 1],
    ["只生成一张白底图", 1],
    ["请生成 ２ 张商品图", 2],
    ["图片2只输出两张", 2],
    ["不要生成两张，只生成1张", 1],
    ["不要生成两张", undefined],
    ["图片1保留第二张图的材质，生成一张桌子", undefined],
    ["每个模型各生成一张", undefined],
] as const)("读取明确的总张数：%s", (prompt, expected) => expect(requestedImageCount(prompt)).toBe(expected));
it.each([
    ["不用严格蒙版", false],
    ["请勿开启严格蒙版", false],
    ["无需严格保护选区外像素", false],
    ["开启严格蒙版，随后取消严格蒙版", false],
    ["不要改柜门，严格保护选区外", true],
    ["不要使用严格蒙版，改为开启严格蒙版", true],
    ["改成蓝色", undefined],
] as const)("识别本轮选区保护意图：%s", (prompt, expected) => expect(strictMaskIntent(prompt)).toBe(expected));
