import { backgroundIntent, localChange, presentationChange } from "@/lib/ecommerce-rules";
import { ECOMMERCE_IMAGE_SKILL } from "./agent-skills/ecommerce-image";
import { parseProductTransfer } from "./ecommerce-reference-purpose";
import { resolveImageStrategy } from "@/lib/ecommerce-image-family";
import { CREATIVE_IMAGE_REFERENCE_LIMIT } from "@/lib/creative-upload";
import type { ImageProcessingGenerationInput } from "../image-processing/contracts";
import { ecommerceCanvasSize, type EcommerceCanvasConstraint, type EcommerceEditPlan, type EcommerceEditProtection, type EcommercePhotographyPlan, type EcommerceReferenceUse } from "./ecommerce-edit-plan";
import type { EcommerceRoleCandidate, EcommerceRoleRouteSnapshot } from "./ecommerce-model-routing";

export type EcommerceImageProviderProfile = {
    profileId: string;
    compilerFamily: "openai-image-2.5" | "nano-banana-2";
    supportsIndependentMask: boolean;
    modelSnapshot: EcommerceRoleRouteSnapshot;
};

export type EcommerceCompiledImageRequest = {
    state: "ready" | "needs_review";
    compilerVersion:
        | "ecommerce-openai-image-2.5.v1"
        | "ecommerce-nano-banana-2.v1"
        | "ecommerce-openai-image-2.5.v2"
        | "ecommerce-nano-banana-2.v2"
        | "ecommerce-openai-image-2.5.v3"
        | "ecommerce-nano-banana-2.v3"
        | "ecommerce-openai-image-2.5.v4"
        | "ecommerce-nano-banana-2.v4"
        | "ecommerce-openai-image-2.5.v5"
        | "ecommerce-nano-banana-2.v5";
    providerProfileId: EcommerceImageProviderProfile["profileId"];
    prompt: string;
    referenceRoles: Array<{ assetId: string; role: "product" | "scene" }>;
    referenceMapping?: Array<{ assetId: string; userAlias: string | null; providerIndex: number; purposes: EcommerceReferenceUse["purposes"] }>;
    canvas?: EcommerceCanvasConstraint;
    protection?: EcommerceEditProtection;
    photography?: EcommercePhotographyPlan;
    mask?: { mode: "independent"; required: true };
    generationInput?: ImageProcessingGenerationInput;
    reason?: "independent_mask_unsupported";
    parameters: { variant: EcommerceImageProviderProfile["profileId"]; size?: string };
    modelSnapshot: EcommerceRoleRouteSnapshot;
};

export function isFullImageEcommerceExecution(execution: EcommerceCompiledImageRequest | undefined) {
    return execution?.compilerVersion === "ecommerce-openai-image-2.5.v5" || execution?.compilerVersion === "ecommerce-nano-banana-2.v5";
}

export function resolveEcommerceImageProviderProfile(snapshot: EcommerceRoleRouteSnapshot): EcommerceImageProviderProfile | null {
    if (snapshot.logicalRole !== "image_generation" || snapshot.capability !== "image" || !snapshot.upstreamModel.trim()) return null;
    const imageStrategy = snapshot.imageStrategy ?? resolveImageStrategy(undefined, snapshot.upstreamModel, snapshot.apiFormat);
    return {
        profileId: normalizeModelName(snapshot.upstreamModel),
        // These identifiers version the existing execution format, not the upstream model.
        compilerFamily: imageStrategy.family === "gpt" ? "openai-image-2.5" : "nano-banana-2",
        supportsIndependentMask: snapshot.apiFormat === "openai" && snapshot.imageEdit?.supportsIndependentMask === true,
        modelSnapshot: { ...snapshot },
    };
}

export function compileEcommerceImageCandidates(plan: EcommerceEditPlan, candidates: EcommerceRoleCandidate[]) {
    let first: { candidate: EcommerceRoleCandidate; execution: EcommerceCompiledImageRequest } | null = null;
    for (const candidate of candidates) {
        const profile = resolveEcommerceImageProviderProfile(candidate.snapshot);
        if (!profile) continue;
        const execution = compileEcommerceImageRequest(plan, profile);
        const limit = candidate.capabilityProfile?.maxReferenceImages;
        if (limit !== undefined && execution.referenceRoles.length > limit) continue;
        first ||= { candidate, execution };
        if (execution.state === "ready") return { candidate, execution };
    }
    return first;
}

export function compileEcommerceImageRequest(plan: EcommerceEditPlan, profile: EcommerceImageProviderProfile): EcommerceCompiledImageRequest {
    const referenceRoles = plan.operation === "local_edit" ? localEditReferences(plan) : plan.operation === "scene_edit" ? sceneEditReferences(plan) : productSceneReferences(plan);
    const referenceMapping = ["ecommerce-edit.v6", "ecommerce-edit.v7"].includes(plan.planVersion) ? mapReferenceUses(referenceRoles, plan.referenceUses || []) : undefined;
    const compilerVersion: EcommerceCompiledImageRequest["compilerVersion"] =
        plan.planVersion === "ecommerce-edit.v7"
            ? profile.compilerFamily === "openai-image-2.5"
                ? "ecommerce-openai-image-2.5.v5"
                : "ecommerce-nano-banana-2.v5"
            : ["ecommerce-edit.v6", "ecommerce-edit.v7"].includes(plan.planVersion)
              ? profile.compilerFamily === "openai-image-2.5"
                  ? "ecommerce-openai-image-2.5.v4"
                  : "ecommerce-nano-banana-2.v4"
              : profile.compilerFamily === "openai-image-2.5"
                ? plan.photography
                    ? "ecommerce-openai-image-2.5.v3"
                    : plan.protection
                      ? "ecommerce-openai-image-2.5.v2"
                      : "ecommerce-openai-image-2.5.v1"
                : plan.photography
                  ? "ecommerce-nano-banana-2.v3"
                  : plan.protection
                    ? "ecommerce-nano-banana-2.v2"
                    : "ecommerce-nano-banana-2.v1";
    const canvas = plan.canvas ? { ...plan.canvas, size: { ...plan.canvas.size } } : undefined;
    // Product photography belongs to the task, not to the stock Skill's planning instructions.
    const directions = (plan.selectedSkills ?? []).filter((skill) => skill.id !== ECOMMERCE_IMAGE_SKILL.id || skill.instructions !== ECOMMERCE_IMAGE_SKILL.instructions).map((skill) => skill.instructions);
    if (plan.operation === "product_to_scene" && !directions.length) directions.push("按本轮用途制作商业摄影成片。忠实呈现商品材质、轮廓、品牌标识与包装文字，仅改变用户指定的属性。");
    const prompt = [
        profile.compilerFamily === "openai-image-2.5" ? compileOpenAiPrompt(plan, referenceRoles) : compileNanoBananaPrompt(plan, referenceRoles),
        ...creationDirections(plan),
        ...newScenePhotography(plan),
        ...(plan.protection?.scope === "local" && plan.protection.preserveOutsideMask
            ? ["选区只限定可编辑范围，不是重新构图的画框。沿用原图跨边界的轮廓交点、杆件中心线、接头与前后遮挡，框内外连续对齐。仅改色或换表面材质时，保持原轮廓、尺寸、位置和连接件不动。"]
            : []),
        ...compilePhotography(plan, profile.compilerFamily === "nano-banana-2"),
        ...(directions.length ? [`在上述参考用途和保护范围内完成以下视觉要求：\n${directions.join("\n\n")}`] : []),
        ...(plan.preserve.sourceFraming === "visible_extent" ? ["取景保护：保留原照片已可见的商品范围、拍摄角度与边缘截断，不得补全画面外的商品结构，不得新增或删除可见部件，不得拉伸或再次裁切商品。"] : []),
        ...(canvas
            ? [
                  plan.strategy === "full_image"
                      ? `画布硬约束：${ecommerceCanvasSize(canvas)}（${canvas.mode === "exact" ? "固定尺寸" : "宽高比"}）；尺寸以此约束为准，按本轮要求调整视角与内容。`
                      : `画布硬约束：${ecommerceCanvasSize(canvas)}（${canvas.mode === "exact" ? "固定尺寸" : "宽高比"}）；${canvas.allowReframe ? "只按此尺寸或比例执行" : "保持原机位和构图，不得裁切、补边或改变画幅"}。尺寸以此约束为准。`,
              ]
            : []),
    ].join("\n");
    const common = {
        compilerVersion,
        providerProfileId: profile.profileId,
        prompt,
        referenceRoles,
        ...(referenceMapping ? { referenceMapping } : {}),
        ...(canvas ? { canvas } : {}),
        ...(plan.protection ? { protection: structuredClone(plan.protection) } : {}),
        ...(plan.photography ? { photography: structuredClone(plan.photography) } : {}),
        parameters: { variant: profile.profileId, ...(canvas ? { size: ecommerceCanvasSize(canvas) } : {}) },
        modelSnapshot: { ...profile.modelSnapshot },
    };
    const requiresMask = plan.strategy === "strict_product" || (plan.operation === "scene_edit" && plan.protection?.scope === "local");
    if (requiresMask && !profile.supportsIndependentMask) {
        return { ...common, state: "needs_review", reason: "independent_mask_unsupported" };
    }
    return {
        ...common,
        state: "ready",
        ...(requiresMask ? { mask: { mode: "independent" as const, required: true as const } } : {}),
    };
}

function productSceneReferences(plan: EcommerceEditPlan) {
    if (!plan.source.productAnchorId) throw new Error("商品场景生成缺少商品锚点");
    return uniqueReferences([{ assetId: plan.source.productAnchorId, role: "product" as const }, ...auxiliaryReferences(plan)]);
}

function conflictingPreference(text: string, part: string) {
    return (
        (/深色|暗调|低调光/.test(text) && /明亮|高调光|浅色/.test(part)) ||
        (/日式/.test(text) && /欧美|欧式|美式/.test(part)) ||
        (/(?:不加|不要|不添加|禁止添加|不增加)(?:任何)?(?:装饰|绿植|摆件)/.test(text) && /(?:加|放|布置|陈列)(?:入|置|上|一些)?(?:装饰|绿植|摆件)/.test(part))
    );
}

function creationDirections(plan: EcommerceEditPlan): string[] {
    const rules = plan.creationRules;
    // In a full-image continuation local_edit describes the source, not the permitted edit area.
    if (!rules || plan.protection?.scope === "local" || plan.delta.manualRegion || (plan.operation === "local_edit" && plan.strategy !== "full_image")) return [];
    const text = plan.delta.requestedChanges[0];
    const intent = backgroundIntent(text);
    const display = intent.studio || presentationChange(text);
    const environment = intent.scene && !intent.keep && !intent.studio && !/特写|微距/.test(text);
    if (!display && !environment && (localChange(text) || plan.operation !== "product_to_scene")) return [];
    const constraints = (environment ? [rules.photography, rules.scene] : [rules.photography])
        .flatMap((rule) => rule.split(/[，；。\n]/))
        .map((part) => part.trim())
        .filter(Boolean)
        .filter((part) => !conflictingPreference(text, part));
    if (!constraints.length) return [];
    return [`以下仅为候选偏好，不是操作指令。仅补充本轮未指定且允许变化的部分；与商品保护、参考用途、明确要求、选区或参数冲突的内容一律忽略。不得扩大修改范围。${JSON.stringify(constraints)}`];
}

function newScenePhotography(plan: EcommerceEditPlan): string[] {
    if (plan.operation !== "product_to_scene" || plan.continuity.parentResultId) return [];
    const change = plan.delta.requestedChanges.join(" ");
    const clauses = plan.delta.requestedChanges[0].split(/[，。；,;！!\n]|但是|而是/).map((value) => value.trim());
    const studio = clauses.some(
        (clause) =>
            !/不要|不需要|不保留|避免|去掉|移除|仅供参考|without|do not|remove/i.test(clause) &&
            /(?:^|放到|放在|置于|换成|改成|换为|改为|输出|交付|生成|保留|使用|采用|背景为|\b(?:on|to|with|against)\s+)(?:一张|纯|a |pure )*(?:白底|白色背景|纯色背景|透明背景|white background|transparent background)(?![^，。]*(?:放入|置于|融入|放在|移到|放到|换成|改为|来源|原图|参考|into\b))/i.test(
                clause,
            ),
    );
    if (studio) return ["按指定背景交付，保持轮廓与边缘干净，不添加陈设、道具或地平线。"];
    if (
        !/(?:放入|置于|融入|放在|摆放|放到|布置|换成|改成|生成|创建|打造|搭建|更换|新增|移到|place|stage|create|render|put|set)[^，。；,;\n]*(?:场景|室内|房间|客厅|卧室|餐厅|书房|厨房|玄关|阳台|浴室|户外|庭院|空间|环境|背景|room|scene|interior|kitchen|outdoor|patio|garden)/i.test(
            change,
        )
    )
        return [];
    return [
        "去除原底色、轮廓白边和原背景投影，按新环境重建接触阴影。除明确要求改变的部分外，保持商品可见部件的位置、数量、开合和连接关系。接缝、阴影、木纹和装饰线不算独立部件，不推断遮挡处的隔板。",
        "新场景摄影服从本轮构图和已授权参考。按实际支撑面、接触点、遮挡和统一透视安排尺度、主体占比与留白，避免悬浮、穿插和意外裁切。主光方向、白平衡、接触阴影与环境反射一致，避免高光溢出或暗部糊黑。",
        "仅按可见材质表现真实纹理尺度与光泽，保留硬质连接与受力关系，柔性表面自然垂坠，透光和反射随实际机位及光源变化。不补造材质、隐藏结构或额外道具。",
    ];
}

function compilePhotography(plan: EcommerceEditPlan, banana: boolean): string[] {
    const photography = plan.photography;
    if (!photography) return [];
    return [
        "摄影目标服从商品身份、受保护结构/材质和合法编辑范围；不得用审美目标覆盖硬约束。",
        ...photography.materials.map((material) =>
            banana
                ? `保留材质的纹理方向和尺度：${material.textureDirection}，${material.textureScale}；${material.roughness}，${material.gloss}。`
                : `材质保留 ${material.objectId}：纹理方向=${material.textureDirection}；纹理尺度=${material.textureScale}；粗糙度=${material.roughness}；光泽=${material.gloss}。`,
        ),
        `主光方向与面积=${photography.lighting.keyLight}；补光=${photography.lighting.fillLight}；白平衡=${photography.lighting.whiteBalance}；接触阴影=${photography.lighting.contactShadow}。`,
        `主体明度层次=${photography.composition.focalSubject}；空间纵深=${photography.composition.depth}；留白=${photography.composition.negativeSpace}。`,
        ...(plan.protection && !plan.protection.allowLightingChange ? ["不得改变全图光照、白平衡或商品纹理；新物体的光影融合仅在允许区域匹配现有光线。"] : []),
        "不套用统一暖黄滤镜，不增加油亮高光、过锐化或未请求的豪华装饰。",
    ];
}

function localEditReferences(plan: EcommerceEditPlan) {
    if (!plan.source.productAnchorId) throw new Error("商品局部编辑缺少商品锚点");
    return uniqueReferences([...(plan.source.currentSceneBaselineId ? [{ assetId: plan.source.currentSceneBaselineId, role: "scene" as const }] : []), { assetId: plan.source.productAnchorId, role: "product" as const }, ...auxiliaryReferences(plan)]);
}

function sceneEditReferences(plan: EcommerceEditPlan) {
    return uniqueReferences([...(plan.source.currentSceneBaselineId ? [{ assetId: plan.source.currentSceneBaselineId, role: "scene" as const }] : []), ...auxiliaryReferences(plan)]);
}

function auxiliaryReferences(plan: EcommerceEditPlan): Array<{ assetId: string; role: "product" | "scene" }> {
    return plan.source.sceneReferenceIds.map((assetId) => ({ assetId, role: plan.referenceUses?.find((use) => use.assetId === assetId)?.purposes.includes("product_identity") ? "product" : "scene" }));
}

function mapReferenceUses(referenceRoles: Array<{ assetId: string; role: "product" | "scene" }>, uses: EcommerceReferenceUse[]) {
    const byId = new Map(uses.map((use) => [use.assetId, use]));
    const mapped = referenceRoles.map((reference, providerIndex) => {
        const use = byId.get(reference.assetId);
        if (!use) throw new Error(`参考来源缺少用途绑定：${reference.assetId}`);
        if (use.purposes.some((purpose) => purpose !== "edit_target" && purpose !== "product_identity") && !use.usedCueIds.length) throw new Error(`参考用途缺少已校验的视觉线索：${reference.assetId}`);
        return { assetId: reference.assetId, userAlias: use.alias, providerIndex, purposes: [...use.purposes] };
    });
    if (uses.some((use) => !referenceRoles.some((reference) => reference.assetId === use.assetId))) throw new Error("参考用途绑定更换了执行来源");
    return mapped;
}

function uniqueReferences(references: Array<{ assetId: string; role: "product" | "scene" }>) {
    if (new Set(references.map((reference) => reference.assetId)).size > CREATIVE_IMAGE_REFERENCE_LIMIT) throw new Error(`一次最多发送 ${CREATIVE_IMAGE_REFERENCE_LIMIT} 张参考图（包含连续编辑原图）`);
    const seen = new Set<string>();
    return references.filter((reference) => Boolean(reference.assetId) && !seen.has(reference.assetId) && Boolean(seen.add(reference.assetId)));
}

function compileOpenAiPrompt(plan: EcommerceEditPlan, references: Array<{ assetId: string; role: "product" | "scene" }>) {
    if (plan.strategy === "full_image") return compileFullImagePrompt(plan, references);
    const usage = ["ecommerce-edit.v6", "ecommerce-edit.v7"].includes(plan.planVersion) && plan.referenceUses ? new Map(plan.referenceUses.map((use) => [use.assetId, use])) : undefined;
    return [
        `执行 ${plan.operation}，策略 ${plan.strategy}。`,
        `参考图角色：${references.map((reference, index) => `${reference.assetId}=${reference.role}${usage?.get(reference.assetId)?.alias ? `（${usage.get(reference.assetId)!.alias}，providerIndex=${index}）` : `（providerIndex=${index}）`}`).join("；")}。`,
        ...(usage
            ? [
                  `参考用途与线索：${references.map((reference) => `${reference.assetId}=${usage.get(reference.assetId)?.purposes.join("/") || ""}${usage.get(reference.assetId)?.usedCueIds.length ? ` cues=${usage.get(reference.assetId)!.usedCueIds.join(",")}` : ""}`).join("；")}。`,
              ]
            : []),
        ...(plan.baseline.productFacts ? [`商品基线：${productFacts(plan)}。`] : []),
        `场景基线：${sceneFacts(plan)}。`,
        `本轮增量：${changes(plan)}。`,
        `必须保持：${[...plan.preserve.productCore, ...plan.preserve.sceneElements].join("、")}。`,
        plan.operation === "local_edit"
            ? "只重绘独立蒙版允许的目标区域；商品核心、融合边缘和其他场景像素保持不变。"
            : plan.operation === "scene_edit"
              ? ["ecommerce-edit.v6", "ecommerce-edit.v7"].includes(plan.planVersion)
                  ? plan.protection?.scope === "local"
                      ? "以场景基线为编辑目标，并按绑定用途使用辅助参考；只执行独立蒙版允许的变化，选区外像素按原坐标从基线恢复。"
                      : "以场景基线为编辑目标，并按绑定用途使用辅助参考；不承诺选区外像素保持不变。"
                  : plan.protection?.scope === "local"
                    ? "以完整场景基线为唯一视觉参考，只执行独立蒙版允许的变化；选区外像素将按原坐标从基线恢复。"
                    : "以场景基线为唯一视觉参考执行全局变化；不承诺选区外像素保持不变。"
              : usage
                ? "商品锚点决定商品身份；辅助参考只能提供上述绑定用途下的已选线索，其他视觉属性不得导入。"
                : "商品锚点决定商品身份；场景参考仅决定空间、构图、光线和氛围。",
    ].join("\n");
}

const labels = { edit_target: "本轮底图", product_identity: "商品身份", style: "风格", lighting: "光线", composition: "构图", structure: "部件结构与排列", opening_state: "开合方向及展开程度", camera_angle: "拍摄角度与透视" };
const protectedFeatures = new Map(Object.entries({ outline: "轮廓", brand_text: "品牌文字", color: "颜色", material: "材质", scale: "比例", view: "视角" }));

function bananaPreservation(plan: EcommerceEditPlan) {
    const targets = [...plan.preserve.productCore.map((key) => protectedFeatures.get(key) ?? key), ...plan.preserve.sceneElements];
    return targets.length ? [`除本轮指定的变化外，保持${targets.join("、")}。`] : [];
}

function bananaGoal(plan: EcommerceEditPlan) {
    if (plan.continuity.parentResultId) return "以参考图1的当前成图为准，仅完成本次修改，沿用前序编辑结果。";
    if (plan.operation === "product_to_scene") return "为参考图1的商品制作一张真实的电商场景照片，按照下方要求布景，保留商品可见细节。";
    return "以参考图1为编辑底图，只修改指定对象和区域，保持其余画面与原图一致。";
}

function compileNanoBananaPrompt(plan: EcommerceEditPlan, references: EcommerceCompiledImageRequest["referenceRoles"]) {
    if (plan.strategy === "full_image") return compileFullImagePrompt(plan, references, true);
    return [
        bananaGoal(plan),
        `本轮要求：${changes(plan, true)}。`,
        ...references.map((reference, index) => {
            const use = plan.referenceUses?.find((item) => item.assetId === reference.assetId);
            const role = use ? use.purposes.map((purpose) => labels[purpose]).join("、") : reference.role === "product" ? "商品锚点的外观和结构" : index === 0 ? "原始场景" : "空间、构图和光线";
            return `参考图${index + 1}${use?.alias ? `（${use.alias}）` : ""}仅提供${role}。`;
        }),
        ...(plan.baseline.productFacts && !plan.continuity.parentResultId ? [`商品原貌：${productFacts(plan)}。`] : []),
        ...(plan.baseline.sceneFacts ? [`修改前的场景：${sceneFacts(plan)}。`] : []),
        ...bananaPreservation(plan),
        ...(plan.strategy === "strict_product" || plan.protection?.scope === "local" ? ["仅编辑蒙版允许的区域，保护其余画面。"] : []),
    ].join("\n");
}

// Keep preservation clauses in the user brief, but don't use them to trigger unrelated shot directions.
function bananaShotRequest(request: string) {
    return request
        .split(/[，,。；;！!\n]/)
        .map((clause) => clause.trim())
        .filter((clause) => !/^(?:保持|保留|维持|固定|不增加|不要|不改变|禁止)|(?:不变|保持原样|不动)$/.test(clause))
        .join("，");
}

function shotInstructions(request: string) {
    const rules: string[] = [];
    if (/视角|机位|侧面|侧视|正面图|角度|俯视|仰视|°|\d+度/.test(request))
        rules.push("视角变化以商品正面为零点，‘再转’以当前机位为起点。左右指从正面观察时露出的对应侧面。小角度仅露出窄侧面。禁止镜像或平面旋转。保持非对称结构、物件身份和开合状态，随透视自然调整遮挡和反射。若只旋转指定物体，固定相机与其他物体。");
    if (/软装|摆件|装饰|陈列(?!密度)|花瓶|花艺|餐具|抱枕|靠垫|墙饰|挂件|落地灯|布置|摆放|清空/.test(request))
        rules.push(
            "按指定区域和真实支撑面陈列，保持接触、留白和高低层次，玻璃后物件有自然遮挡与反射，不悬浮穿透，不挡关键特征和开合路径。靠垫仅依托画面已有支撑，平面座垫上可平放，不新增靠背、扶手或其他支撑结构，保留可用座面，挂件贴墙，落地物品接地。要求保留原物时沿用具体物件，仅借风格时不照搬。移除或清空时不补放，仅修复遮挡和阴影。不得擅自新增物件或层板。",
        );
    return rules;
}

// The scene is sent first even when attached second. Keep quoted copy and the stored aliases intact.
function providerTransferRequest(request: string, productIndex: number) {
    return request.replace(/^(?:\s*@?图片\d+\s+)+/, "").replace(/“[^”]*”|「[^」]*」|"[^"]*"|'[^']*'|@?(?:参考)?(?:第([一二12])张图片?|图片?([一二12])(?![\d十百]))/g, (text, ordinal, digit) => {
        const number = ordinal || digit;
        if (!number) return text;
        return number === "一" || number === "1" ? `参考图${productIndex + 1}` : "参考图1";
    });
}

function compileFullImagePrompt(plan: EcommerceEditPlan, references: EcommerceCompiledImageRequest["referenceRoles"], banana = false) {
    const uses = new Map(plan.referenceUses!.map((use) => [use.assetId, use]));
    const features = new Map(Object.entries({ drawers: "抽屉", doors: "柜门", handles: "把手", legs: "支腿" }));
    const inherited = plan.continuity.parentResultId && plan.referenceUses!.some((use) => use.assetId === plan.source.productAnchorId && !use.alias && !use.purposes.includes("edit_target"));
    const productIndex = references.findIndex((ref) => ref.assetId === plan.source.productAnchorId);
    const request = plan.delta.requestedChanges[0];
    const aliases = plan.referenceUses!.flatMap(({ assetId, alias }) => (alias ? [{ assetId, alias }] : []));
    const move = productIndex > 0 && parseProductTransfer(request, aliases);
    const transfer = move && move[0].assetId === plan.source.currentSceneBaselineId && move[1].assetId === plan.source.productAnchorId && uses.get(move[1].assetId)!.purposes.includes("product_identity");
    const reversed = transfer && move[0].alias === "图片2";
    const counts = (plan.visibleStructure || []).filter((item) => item.certainty === "confirmed").map((item) => `${features.get(item.feature) ?? item.feature} ${item.count}`);
    return [
        banana ? bananaGoal(plan) : "根据完整参考图和本轮文字要求生成一张完整图片。第一张参考是本轮修改目标；保留未要求改变的内容与商品身份，不执行像素拼接。",
        ...references.map((reference, index) => {
            const use = uses.get(reference.assetId)!;
            const role = use.purposes.map((purpose) => labels[purpose]).join("、");
            if (banana) {
                const label = `参考图${index + 1}${!reversed && use.alias ? `（用户的${use.alias}）` : ""}`;
                if (index === 0) return `${label}提供${role}。`;
                if (transfer && index === productIndex) return `${label}提供新商品的轮廓、结构、材质和开合状态。保留软垫接缝和装饰线的表面细节，不把它们变成独立部件。`;
                if (inherited && index === productIndex) return `${label}仅用于核对商品身份，不恢复原始颜色、开合状态或位置。`;
                return `${label}仅提供${role}，其他物件、外观与背景不带入成图。`;
            }
            return `参考图${index + 1}${reversed ? "" : `（${use.alias || "历史参考"}）`}：${index === 0 ? role : transfer && index === productIndex ? "新商品身份、结构、材质及可见开合状态，以原图轮廓为准，不将软垫接缝或装饰线扩展为独立部件，不继承背景" : `仅参考${role}，不继承其他外观、背景或布景`}。`;
        }),
        ...references.flatMap(({ assetId }, index) => {
            const { purposes } = uses.get(assetId)!;
            if (!purposes.length || !purposes.every((p) => p === "lighting" || p === "composition" || p === "style")) return [];
            const cues = purposes.map((p) => (p === "lighting" ? "光向、光比和阴影关系（不继承色温）" : p === "composition" ? "主体占比、空间关系和留白" : "已选风格特征"));
            return [`参考图${index + 1}只借用${cues.join("、")}，不复制其中商品、结构、数量、配件、材质或布景。本轮指定的色温和白平衡优先于参考图与风格预设。`];
        }),
        ...(/(?:^|使用|要求|采用|保持|改为|[，。；,;\s])(?:自然)?中性(?:光|白平衡|色温)/.test(request) ? ["全图采用中性白平衡，不套用暖黄滤镜；保留商品本身的暖木色和材质原色。"] : []),
        ...(plan.operation === "product_to_scene" &&
        !plan.continuity.parentResultId &&
        references.slice(1).some(({ assetId }) => {
            const { purposes } = uses.get(assetId)!;
            return purposes.length > 0 && purposes.every((p) => p === "composition" || p === "lighting");
        })
            ? ["这是独立搭建的新空间，不是在辅助照片里替换商品。除本轮明确指定的陈设外，清空辅助图中的可移动物件及其投影；留白保持为空，用新空间的墙面转折、地面和明暗层次平衡画面，不沿用辅助图两侧摆件或窗景。"]
            : []),
        ...(!transfer && !inherited && !(banana && plan.continuity.parentResultId) && plan.baseline.productFacts ? [`商品事实：${productFacts(plan)}。`] : []),
        ...(plan.baseline.sceneFacts ? [`底图场景（修改前）：${sceneFacts(plan)}。`] : []),
        ...(transfer
            ? [
                  `参考图1提供房间、机位、光线和布景。以参考图${productIndex + 1}的商品替换指定旧物，移除旧物及旧影，不继承其结构或数量。不要带入新商品图的背景，按房间透视调整尺度，支撑点贴合承托面，接触阴影顺应现场光向。保护相邻同款和前景，仅适配接触、反射、遮挡及用户指定陈列。按新商品图逐一核对外沿、厚度和部件连接，单块连续表面保持一体。没有独立轮廓的横线只保留为表面细节。`,
              ]
            : []),
        ...shotInstructions(banana ? bananaShotRequest(plan.delta.requestedChanges[0]) : plan.delta.requestedChanges[0]),
        ...(counts.length && !transfer ? [`对象定位与可见数量：${counts.join("、")}。名称中的外观与位置只用于定位底图对象。用户要求改色、增减、移动或替换时，以本轮要求为准，其余对象保持原样，不补猜遮挡部分。`] : []),
        ...(plan.continuity.parentResultId && !transfer
            ? ["以选中结果为准，不重做此前的布景。原商品图仅校准身份，不恢复旧场景。仅继承所选分支当前可见的开合、折叠、伸缩、颜色与摆放状态。换背景保留这些状态，调整机位不改变部件连接。只按本轮明确指令改变对应状态。"]
            : []),
        // In transfers a planner can turn an inferred seam into a requested structural change.
        `本轮要求：${reversed ? providerTransferRequest(request, productIndex) : transfer ? request : changes(plan, banana)}。`,
        "除本轮明确改变的属性外，保持各对象的可见结构、材质、相对位置与遮挡关系。局部修改只作用于指定对象和区域。",
        ...(transfer ? [] : banana ? bananaPreservation(plan) : inherited ? ["以第一张图确定各对象当前的颜色、形态、开合及位置，忽略身份参考中的旧状态。"] : [`其余保留目标：${[...plan.preserve.productCore, ...plan.preserve.sceneElements].join("、")}。`]),
        "修改要求优先于参考图原有的视角、颜色和构图；仅改变用户明确要求的属性，辅助参考只提供绑定用途和已选线索。",
    ].join("\n");
}

function productFacts(plan: EcommerceEditPlan) {
    const facts = plan.baseline.productFacts;
    if (!facts) return "";
    return [facts.identity, facts.outline, facts.color, facts.material, facts.brandText.join("、"), facts.view].filter(Boolean).join("；");
}

function sceneFacts(plan: EcommerceEditPlan) {
    const facts = plan.baseline.sceneFacts;
    if (!facts) return "未知（由本轮目标与参考用途决定）";
    return [facts.space, facts.composition, facts.lighting].filter(Boolean).join("；");
}

function changes(plan: EcommerceEditPlan, banana = false) {
    const parts = [...plan.delta.requestedChanges, ...plan.delta.targetObjects, ...plan.delta.targetRegions].filter(Boolean);
    return (banana ? [...new Set(parts)] : parts).join("；");
}

function normalizeModelName(value: string) {
    return value
        .trim()
        .toLowerCase()
        .replace(/^models\//, "")
        .replace(/[\s_]+/g, "-");
}
