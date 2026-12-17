import { CREATIVE_IMAGE_REFERENCE_LIMIT } from "@/lib/creative-upload";
import type { ImageProcessingGenerationInput } from "../image-processing/contracts";
import { ecommerceCanvasSize, type EcommerceCanvasConstraint, type EcommerceEditPlan, type EcommerceEditProtection, type EcommercePhotographyPlan, type EcommerceReferenceUse } from "./ecommerce-edit-plan";
import type { EcommerceRoleCandidate, EcommerceRoleRouteSnapshot } from "./ecommerce-model-routing";

type GptImageVariant = `gpt-image-2.${number}-${"flare" | "sunburst"}`;

export type EcommerceImageProviderProfile = {
    profileId: GptImageVariant | "nano-banana-2";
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

function isGptImageVariant(model: string): model is GptImageVariant {
    return /^gpt-image-2\.\d+-(flare|sunburst)$/.test(model);
}

export function resolveEcommerceImageProviderProfile(snapshot: EcommerceRoleRouteSnapshot): EcommerceImageProviderProfile | null {
    if (snapshot.logicalRole !== "image_generation" || snapshot.capability !== "image") return null;
    const model = normalizeModelName(snapshot.upstreamModel);
    if (isGptImageVariant(model)) {
        return {
            profileId: model,
            compilerFamily: "openai-image-2.5",
            supportsIndependentMask: snapshot.apiFormat === "openai" && snapshot.imageEdit?.supportsIndependentMask === true,
            modelSnapshot: { ...snapshot },
        };
    }
    if (model === "nano-banana-2") {
        return {
            profileId: "nano-banana-2",
            compilerFamily: "nano-banana-2",
            supportsIndependentMask: false,
            modelSnapshot: { ...snapshot },
        };
    }
    return null;
}

export function compileEcommerceImageCandidates(plan: EcommerceEditPlan, candidates: EcommerceRoleCandidate[]) {
    let first: { candidate: EcommerceRoleCandidate; execution: EcommerceCompiledImageRequest } | null = null;
    for (const candidate of candidates) {
        const profile = resolveEcommerceImageProviderProfile(candidate.snapshot);
        if (!profile) continue;
        const execution = compileEcommerceImageRequest(plan, profile);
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
    const prompt = [
        profile.compilerFamily === "openai-image-2.5" ? compileOpenAiPrompt(plan, referenceRoles) : compileNanoBananaPrompt(plan, referenceRoles),
        ...newScenePhotography(plan),
        ...compilePhotography(plan),
        ...(plan.selectedSkills?.length ? [`执行本轮明确选择的 Skill，且不得突破上述参考用途和保护约束：\n${plan.selectedSkills.map((skill) => skill.instructions).join("\n\n")}`] : []),
        ...(plan.preserve.sourceFraming === "visible_extent" ? ["取景保护：保留原照片已可见的商品范围、拍摄角度与边缘截断，不得补全画面外的商品结构，不得新增或删除可见部件，不得拉伸或再次裁切商品。"] : []),
        ...(canvas
            ? [
                  plan.strategy === "full_image"
                      ? `画布硬约束：${ecommerceCanvasSize(canvas)}（${canvas.mode}）；尺寸以此约束为准，按本轮要求调整视角与内容。`
                      : `画布硬约束：${ecommerceCanvasSize(canvas)}（${canvas.mode}）；${canvas.allowReframe ? "只按此尺寸或比例执行" : "保持原机位和构图，不得裁切、补边或改变画幅"}。尺寸以此约束为准。`,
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

function newScenePhotography(plan: EcommerceEditPlan): string[] {
    if (plan.operation !== "product_to_scene" || plan.continuity.parentResultId) return [];
    const change = plan.delta.requestedChanges.join(" ");
    if (/白底|白色背景|纯色背景|透明背景|white background|transparent background/i.test(change)) return ["按指定背景交付，保持轮廓与边缘干净，不添加陈设、道具或地平线。"];
    if (
        !/(?:放入|置于|融入|放在|摆放|放到|布置|换成|改成|生成|创建|打造|搭建|更换|新增|移到|place|stage|create|render|put|set)[^，。；,;\n]*(?:场景|室内|房间|客厅|卧室|餐厅|书房|厨房|玄关|阳台|浴室|户外|庭院|空间|环境|背景|room|scene|interior|kitchen|outdoor|patio|garden)/i.test(
            change,
        )
    )
        return [];
    return [
        "新场景摄影服从本轮构图和已授权参考。按实际支撑面、接触点、遮挡和统一透视安排尺度、主体占比与留白，避免悬浮、穿插和意外裁切。主光方向、白平衡、接触阴影与环境反射一致，避免高光溢出或暗部糊黑。",
        "仅按可见材质表现真实纹理尺度与光泽，保留硬质连接与受力关系，柔性表面自然垂坠，透光和反射随实际机位及光源变化。不补造材质、隐藏结构或额外道具。",
    ];
}

function compilePhotography(plan: EcommerceEditPlan): string[] {
    const photography = plan.photography;
    if (!photography) return [];
    return [
        "摄影目标服从商品身份、受保护结构/材质和合法编辑范围；不得用审美目标覆盖硬约束。",
        ...photography.materials.map((material) => `材质保留 ${material.objectId}：纹理方向=${material.textureDirection}；纹理尺度=${material.textureScale}；粗糙度=${material.roughness}；光泽=${material.gloss}。`),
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

function compileNanoBananaPrompt(plan: EcommerceEditPlan, references: Array<{ assetId: string; role: "product" | "scene" }>) {
    if (plan.strategy === "full_image") return compileFullImagePrompt(plan, references);
    const usage = ["ecommerce-edit.v6", "ecommerce-edit.v7"].includes(plan.planVersion) && plan.referenceUses ? new Map(plan.referenceUses.map((use) => [use.assetId, use])) : undefined;
    return [
        `任务：${plan.operation}；策略：${plan.strategy}。`,
        ...references.map(
            (reference, index) =>
                `参考图${index + 1}（${reference.role === "product" ? "商品锚点" : "场景参考"}，providerIndex=${index}${usage?.get(reference.assetId)?.alias ? `，${usage.get(reference.assetId)!.alias}` : ""}）：${reference.assetId}${usage?.get(reference.assetId)?.purposes.length ? `；用途=${usage.get(reference.assetId)!.purposes.join("/")}` : ""}。`,
        ),
        ...(plan.baseline.productFacts ? [`商品事实：${productFacts(plan)}。`] : []),
        `底图场景（修改前）：${sceneFacts(plan)}。`,
        `只执行本轮变化：${changes(plan)}。`,
        `禁止改变：${[...plan.preserve.productCore, ...plan.preserve.sceneElements].join("、")}。`,
    ].join("\n");
}

function compileFullImagePrompt(plan: EcommerceEditPlan, references: EcommerceCompiledImageRequest["referenceRoles"]) {
    const uses = new Map(plan.referenceUses!.map((use) => [use.assetId, use]));
    const labels = { edit_target: "本轮底图", product_identity: "商品身份", style: "风格", lighting: "光线", composition: "构图", structure: "部件结构与排列", opening_state: "开合方向及展开程度", camera_angle: "拍摄角度与透视" };
    const features = new Map(Object.entries({ drawers: "抽屉", doors: "柜门", handles: "把手", legs: "支腿" }));
    const inherited = plan.continuity.parentResultId && plan.referenceUses!.some((use) => use.assetId === plan.source.productAnchorId && !use.alias && !use.purposes.includes("edit_target"));
    const counts = (plan.visibleStructure || []).filter((item) => item.certainty === "confirmed").map((item) => `${features.get(item.feature) ?? item.feature} ${item.count}`);
    return [
        "根据完整参考图和本轮文字要求生成一张完整图片。第一张参考是本轮修改目标；保留未要求改变的内容与商品身份，不执行像素拼接。",
        ...references.map((reference, index) => {
            const use = uses.get(reference.assetId)!;
            const role = use.purposes.map((purpose) => labels[purpose]).join("、");
            return `参考图${index + 1}（${use.alias || "历史参考"}）：${index === 0 ? role : `仅参考${role}，不继承其他外观、背景或布景`}。`;
        }),
        ...(!inherited && plan.baseline.productFacts ? [`商品事实：${productFacts(plan)}。`] : []),
        ...(plan.baseline.sceneFacts ? [`底图场景（修改前）：${sceneFacts(plan)}。`] : []),
        ...(counts.length ? [`对象定位与可见数量：${counts.join("、")}。名称中的外观与位置只用于定位底图对象。用户要求改色、增减、移动或替换时，以本轮要求为准，其余对象保持原样，不补猜遮挡部分。`] : []),
        ...(plan.continuity.parentResultId ? ["以选中结果为准，不重做此前的布景。原商品图仅校准身份，不恢复旧场景。"] : []),
        `本轮要求：${changes(plan)}。`,
        "除本轮明确改变的属性外，保持各对象的可见结构、材质、相对位置与遮挡关系。局部修改只作用于指定对象和区域。",
        ...(inherited ? ["以第一张图确定各对象当前的颜色、形态、开合及位置，忽略身份参考中的旧状态。"] : [`其余保留目标：${[...plan.preserve.productCore, ...plan.preserve.sceneElements].join("、")}。`]),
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

function changes(plan: EcommerceEditPlan) {
    return [...plan.delta.requestedChanges, ...plan.delta.targetObjects, ...plan.delta.targetRegions].filter(Boolean).join("；");
}

function normalizeModelName(value: string) {
    return value
        .trim()
        .toLowerCase()
        .replace(/^models\//, "")
        .replace(/[\s_]+/g, "-");
}
