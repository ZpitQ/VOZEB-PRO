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
    return `把@图片1的新商品放入@图片2的房间，完整替换原主体。仅以新商品确定结构、材质和比例，根据空间重新确定摆放位置、尺寸、接地阴影和前后遮挡，不保留旧商品或其配件。${camera}，${display}。`;
}
