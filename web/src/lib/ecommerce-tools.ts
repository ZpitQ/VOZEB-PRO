export const seriesViews = ["正面平视", "露出商品左侧约10°", "露出商品右侧约10°", "功能展示", "细节特写"];
export function seriesPrompt(view: string) {
    const change =
        view === "功能展示"
            ? "调整构图展示当前可见的使用功能，不新增部件"
            : view === "细节特写"
              ? "调整机位并推进镜头，选取一处清晰可见的材质交界或工艺连接处拍摄局部微距特写，让该细节充满画面，允许商品边缘出画，不展示商品全貌，不虚构内部结构"
              : `调整摄影机位至${view}`;
    return `@图片1 以这张图为基准，只${change}。保持商品结构、开合状态、房间、软装和光线不变。`;
}
export function requiredImages(text: string) {
    return Math.max(0, ...Array.from(text.matchAll(/(?:图片?|第(?=\d+张图))([0-9]+)|(?:图|第(?=.张图))([一二三四五六七八九])/gu), (m) => (m[1] ? Number(m[1]) : "一二三四五六七八九".indexOf(m[2]) + 1)));
}
export const cameras = ["保持原机位", "正面平视", "轻微俯拍"];
export const displays = ["保留环境陈列", "减少摆件", "清空商品表面"];
export function roomPrompt(camera: string, display: string) {
    return `把@图片1的新商品放入@图片2的房间，完整替换原主体。保持新商品的结构、材质和比例，根据空间重新确定摆放位置、尺寸、接地阴影和前后遮挡，不保留旧商品或其配件。${camera}，${display}。`;
}

const declined = /(?:不要|不需要|不必|不用|无需|勿|别|取消|关闭|禁用|不)\s*(?:再|去)?(?:使用|用|启用|开启|打开|做|进行)?\s*$/u;

export function strictMaskIntent(prompt: string) {
    let enabled: boolean | undefined;
    for (const match of prompt.matchAll(/严格保护选区外|严格蒙版/gu)) enabled = !declined.test(prompt.slice(0, match.index));
    return enabled;
}

export function requestedImageCount(prompt: string) {
    // 只读明确的出图指令，不把参考图编号、家具数量或逐模型数量当作总张数。
    const text = prompt.normalize("NFKC");
    let count: number | undefined;
    for (const match of text.matchAll(/(?:生成|出图|输出|制作|绘制)\s*([0-9]+|[一二两三四五六七八九十])\s*张(?=图|照|效果图|渲染图|海报|成片|商品图|主图|白底图|场景图|详情图|即可|就好|[\s，,。；;！!、]|$)/gu)) {
        const before = text.slice(0, match.index);
        if (declined.test(before) || /(?:各|分别|每个模型|每款模型)\s*$/u.test(before)) continue;
        count = /^[0-9]/.test(match[1]) ? Number(match[1]) : "一二三四五六七八九十".indexOf(match[1].replace("两", "二")) + 1;
    }
    return count;
}

export function isIndependentEcommerceCreation(prompt: string) {
    const brief = prompt.trim().replace(/(?:不(?:要|用|再)?|无需|请勿)(?:引用|参考|沿用|继承)(?:上文|上下文|上一张(?:图)?|之前的图片?|原图|旧图)(?:或任何旧图)?/gu, "");
    const fresh = /^(?:独立新作|全新创作|另起新作)|^(?:[，,。；;\s]*)(?:请|帮我|请帮我)?(?:重新)?(?:生成|制作|创作|绘制|新建|设计)(?:一|两|多|几|\d+)张/u.test(brief);
    return fresh && !/同款|同一|这款|这个|这张|该商品|原图|原来|原有|上[一张次轮]|之前|刚才|参考|基于|沿用|继续|保持|保留|不变|再来|改成|换成|替换|图[一二三\d]/u.test(brief);
}
