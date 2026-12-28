export const defaultEcommerceRules = {
    photography: "真实呈现材质和结构，保持自然透视、合理接触阴影，突出商品，避免过度锐化。",
    scene: "空间尺度合理，商品与环境光影统一；陈列简洁，不遮挡商品，不暗示额外配件。",
    optimization: "使用简洁中文，保留否定条件和图片引用，不虚构属性；局部修改只描述目标。",
};
export type EcommerceRules = typeof defaultEcommerceRules;
export type ImageRules = Pick<EcommerceRules, "photography" | "scene">;

export function readEcommerceRules(value: unknown): EcommerceRules | undefined {
    if (!value || typeof value !== "object" || !("photography" in value) || !("scene" in value) || !("optimization" in value)) return;
    const { photography, scene, optimization } = value;
    if (typeof photography !== "string" || typeof scene !== "string" || typeof optimization !== "string" || !photography.trim() || !scene.trim() || !optimization.trim()) return;
    return { photography: photography.trim(), scene: scene.trim(), optimization: optimization.trim() };
}

const studio =
    /(?:^|[，。；,;\s]|换成|改成|换为|改为|输出|交付|生成|制作|采用|使用|背景换成|背景为|放到|置于|要求)(?:一张|a )?(?:纯|pure )?(?:白底(?:图)?|白色?背景|纯色背景|透明背景|white background|transparent background)(?=$|[，。；,;\s！!]|并|且|同时|图|照)/i;
const keepRoom = /(?:保留|沿用|保持|不改动?)(?:完整|整个)?(?:原有的?|原来的?|原|当前|这个|现有的?)?(?:房间|客厅|场景|环境|布景|空间|背景)|(?:房间|客厅|场景|环境|背景)[^，。；]{0,8}不变/;
const newScene =
    /(?:换场景|换个场景|更换(?:整个|整体)?(?:场景|环境|房间|背景)|场景图|(?:放入|置于|融入|放在|摆放|放到|放进|布置|换成|改成|换到|生成|创建|设计|打造|搭建|移到|place|stage|create|render|put|set)[^，。；,;\n]*(?:场景|室内|房间|客厅|卧室|餐厅|书房|厨房|玄关|阳台|浴室|户外|庭院|空间|环境|背景|room|scene|interior|kitchen|outdoor|patio|garden))/i;
export function backgroundIntent(text: string) {
    const clauses = text
        .replace(/@图片\d+/gu, " ")
        .split(/[，。；,;！!\n]|但是|而是/)
        .map((s) => s.trim())
        .filter((s) => !/^(?:不要|不需要|不保留|避免|去掉|移除|无需|别|without|do not|remove)/i.test(s));
    return { studio: clauses.some((s) => studio.test(s)), keep: clauses.some((s) => keepRoom.test(s)), scene: clauses.some((s) => newScene.test(s)) };
}

export function localChange(text: string) {
    return /局部修改|选区|(?:仅|只)(?:将|把|对|修改|更改|调整|改变|改|换|替换)|(?:墙面?|沙发|背景墙)(?:的颜色)?改成/.test(text);
}
export function presentationChange(text: string) {
    return /(?:调整|改变|换|切换|移动)(?:摄影)?机位|换角度|调整视角|推进镜头|特写|微距|放大|功能展示|调整构图展示当前可见的使用功能|白底图|商品主图|close[- ]up/i.test(text);
}
