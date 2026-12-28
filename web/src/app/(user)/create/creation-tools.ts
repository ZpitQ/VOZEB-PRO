export const drafts = {
    商品主图: "为我的商品制作主图，主体居中、完整展示，背景简洁，清晰呈现商品外观。",
    场景图: "为商品设计符合实际用途的使用场景，突出主体，光影自然。",
    详情特写: "制作商品详情特写，突出材质纹理和工艺细节。",
    营销海报: "制作商品营销海报，突出核心卖点，为标题和活动信息预留空间。",
    换场景: "@图片1 将商品放入简约明亮的客厅，保持商品原有结构、颜色、材质和开合状态，光影和接地自然。",
    白底图: "@图片1 将背景换成纯白色，完整展示商品，保持商品结构、材质、颜色和拍摄角度不变。",
    细节特写: "@图片1 调整构图，放大商品可见的材质与工艺细节，不虚构隐藏结构。",
    局部修改: "@图片1 只修改指定区域，其余部分保持不变。修改要求：",
};
export const referenceRoles = { 商品融入场景: "场景", 参考风格: "风格", 参考构图: "构图", 多角度参考: "商品身份" };
export function hasBody(prompt: string) {
    return !!prompt.replace(/@图片\d+/gu, "").trim();
}
export function referenceDraft(roles: string[]) {
    const product = roles.indexOf("商品") + 1;
    const scene = roles.indexOf("场景") + 1;
    if (scene && roles.length === 2) return `把@图片${product}的商品放入@图片${scene}的场景，保持商品结构和材质不变。`;
    return (
        roles
            .map((role, i) => {
                const image = `@图片${i + 1}`;
                if (role === "场景" || (!scene && role === "商品")) return `修改${image}`;
                return `参考${image}的${role === "商品" ? "商品身份" : role}`;
            })
            .join("，") + "。"
    );
}

export function creationTools({ busy, images, results, baseline, canUseSingleModel }: { busy: boolean; images: number; results: number; baseline: boolean; canUseSingleModel: boolean }) {
    if (busy) return [];
    if (images >= 2) return Object.keys(referenceRoles);
    if (images === 1) return ["换场景", "白底图", "细节特写", "多角度拍摄"];
    if (baseline) return ["换角度", "换场景", "局部修改", ...(canUseSingleModel ? ["系列生图"] : []), "保存房间", ...(results > 1 ? ["选择基准图"] : [])];
    if (results) return ["选择基准图"];
    return ["商品主图", "场景图", "详情特写", "营销海报"];
}
