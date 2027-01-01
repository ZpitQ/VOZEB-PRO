"use client";

import { EcommerceSeries } from "./components/ecommerce-series";
import { EcommerceTools } from "./components/ecommerce-tools";
import { App, Button, Drawer, Grid, Image, Modal } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { ChevronsDown, FolderOpen, History, Plus, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { CREATIVE_UPLOAD_MAX_BYTES, isCreativeUploadMimeType } from "@/lib/creative-upload";
import type { CreateOverviewAsset } from "@/lib/create-workbench-overview";
import type { CreativeAsset, CreativeGenerationPreferences, CreativeMessage } from "@/lib/creative-runtime-contract";
import { creativeImageReferenceLimit, reconcileCreativeGenerationPreferences } from "@/lib/creative-model-capabilities";
import { isIndependentEcommerceCreation, requestedImageCount, seriesPrompt, seriesViews, strictMaskIntent } from "@/lib/ecommerce-tools";
import { cn } from "@/lib/utils";
import { useCreativeAgentModels } from "@/hooks/use-creative-agent-options";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { getCreativeAgentRun, type CreativeAgentRun } from "@/services/api/creative";
import { optimizePrompt } from "@/services/api/prompt-optimization";
import { usePublicSessionStore } from "@/stores/use-public-session-store";
import type { PublicGalleryItem } from "@/services/api/work-governance";
import { createAgentDraftFromHash } from "@/lib/create-agent-prompt";
import { resolveSiteTitle } from "@/lib/site-brand";

import { creationTools, drafts, hasBody, referenceRoles } from "./creation-tools";
import { ReferenceRoles } from "./components/reference-roles";
import { CreativeComposer } from "./components/creative-composer";
import { CreativeAssetsPanel } from "./components/creative-assets-panel";
import { CreativeConversationList } from "./components/creative-conversation-list";
import { CreateInspirationGallery } from "./components/create-inspiration-gallery";
import { DraftSelectionButton, SubmittedSelection, type DraftSelection } from "./components/creative-scene-selection-panel";
import { CreativeMessages } from "./components/creative-messages";
import { CreateWorkbenchOverview } from "./components/create-workbench-overview";
import { publicCreativeAssetPrompt, remapCreativeAssetReferences } from "./components/creative-asset-mention";
import { createConversationHref, createConversationIdFromSearch } from "./create-conversation-navigation";
import { creativeConversationScrollTransition } from "./create-conversation-scroll";
import { useCreateAgent } from "./use-create-agent";

function isReferenceTool(name: string): name is keyof typeof referenceRoles {
    return Object.hasOwn(referenceRoles, name);
}
export default function CreatePage() {
    const { message } = App.useApp();
    const router = useRouter();
    const screens = Grid.useBreakpoint();
    const inputRef = useRef<TextAreaRef>(null);
    const attachmentInputRef = useRef<HTMLInputElement>(null);
    const navigationConversationRef = useRef<string | undefined>(undefined);
    const initialPromptRestoredRef = useRef(false);
    const conversationScrollRef = useRef<HTMLElement>(null);
    const composerHostRef = useRef<HTMLDivElement>(null);
    const composerLayoutRef = useRef<DOMRect | null>(null);
    const conversationWasLoadingRef = useRef(false);
    const previousScrollTopRef = useRef(0);
    const awayFromLatestRef = useRef(false);
    const scrollingAwayFromLatestRef = useRef(false);
    const touchScrollYRef = useRef<number | undefined>(undefined);
    const promptValueRef = useRef("");
    const promptRevisionRef = useRef(0);
    const optimizingRef = useRef(false);
    const optimizationContextRevision = useRef(0);
    const [prompt, setPrompt] = useState("");
    const [undoPrompt, setUndoPrompt] = useState<string>();
    const [optimizingPrompt, setOptimizingPrompt] = useState(false);
    const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
    const [smartPlanning, setSmartPlanning] = useState(true);
    const creationMode = "image" as const;
    const [requestedPreferences, setRequestedPreferences] = useState<CreativeGenerationPreferences>({ mode: "image" });
    const [historyOpen, setHistoryOpen] = useState(false);
    const [assetsOpen, setAssetsOpen] = useState(false);
    const [awayFromLatest, setAwayFromLatest] = useState(false);
    const [composerExpanded, setComposerExpanded] = useState(true);
    const owner = usePublicSessionStore((state) => state.payload?.user?.id);
    const previousOwner = useRef(owner);
    const [selection, setSelection] = useState<DraftSelection>();
    const [strictMask, setStrictMask] = useState(false);
    const [baselineId, setBaselineId] = useState<string>();
    const [pickingBase, setPickingBase] = useState(false);
    const [pickingAngle, setPickingAngle] = useState<string>();
    const [referenceTool, setReferenceTool] = useState<keyof typeof referenceRoles>();
    const [failedImages, setFailedImages] = useState<string[]>([]);
    const [needsRebind, setNeedsRebind] = useState(false);
    const [tool, setTool] = useState<{ name: string; ids: string[]; roles?: string[]; added?: string; before: string; filled: string }>();
    const publicSettings = usePublicSessionStore((state) => state.payload?.settings);
    const siteTitle = resolveSiteTitle(publicSettings?.site?.title);
    const [series, setSeries] = useState<string>();
    const [roomBase, setRoomBase] = useState<string>();
    const [room, setRoom] = useState<string>();
    const agent = useCreateAgent();
    const [endingRunId, setEndingRunId] = useState<string>();
    const openAgentConversation = agent.openConversation;
    const newAgentConversation = agent.newConversation;
    const hasConversation = agent.messages.length > 0;
    const showConversation = hasConversation || agent.conversationLoading;
    const modelOptions = useCreativeAgentModels();
    const selectedModels = modelOptions.filter((model) => selectedModelIds.includes(model.id));
    // 多模型要求每个模型至少一张，临时下限不能写回用户的选择。
    const generationPreferences = reconcileCreativeGenerationPreferences(requestedPreferences, selectedModels);
    const referenceLimit = creativeImageReferenceLimit(smartPlanning ? [] : selectedModels);
    const updatePrompt = useCallback((value: string) => {
        promptValueRef.current = value;
        promptRevisionRef.current += 1;
        setUndoPrompt(undefined);
        setPrompt(value);
    }, []);

    const clearTools = useCallback(() => {
        setTool(undefined);
        setNeedsRebind(false);
        setBaselineId(undefined);
        setPickingBase(false);
        setPickingAngle(undefined);
        setReferenceTool(undefined);
        setStrictMask(false);
        setRoom(undefined);
        setSeries(undefined);
        setRoomBase(undefined);
    }, []);
    const clearDraft = useCallback(() => {
        clearTools();
        setFailedImages([]);
        updatePrompt("");
    }, [clearTools, updatePrompt]);
    useEffect(() => {
        const restore = () => {
            const conversationId = createConversationIdFromSearch(window.location.search);
            navigationConversationRef.current = conversationId;
            clearDraft();
            if (!conversationId) return newAgentConversation();
            void openAgentConversation(conversationId).catch((error) => {
                if (navigationConversationRef.current !== conversationId) return;
                message.error(error instanceof Error ? error.message : "恢复对话失败");
                router.replace("/create");
            });
        };
        restore();
        window.addEventListener("popstate", restore);
        return () => window.removeEventListener("popstate", restore);
    }, [clearDraft, message, newAgentConversation, openAgentConversation, router]);

    useEffect(() => {
        if (initialPromptRestoredRef.current) return;
        initialPromptRestoredRef.current = true;
        const incomingDraft = createAgentDraftFromHash(window.location.hash);
        if (!incomingDraft?.prompt) return;
        if (incomingDraft.prompt) updatePrompt(incomingDraft.prompt);
        router.replace("/create");
        window.requestAnimationFrame(() => inputRef.current?.focus());
        message.success("已填入创作需求");
    }, [message, router, updatePrompt]);

    useEffect(() => {
        if (!agent.conversationId || navigationConversationRef.current === agent.conversationId || createConversationIdFromSearch(window.location.search) === agent.conversationId) return;
        router.replace(createConversationHref(agent.conversationId), { scroll: false });
    }, [agent.conversationId, router]);

    useEffect(() => {
        // 首次加载用户信息不是账号切换，不能抹掉已经点选的草稿。
        if (previousOwner.current && previousOwner.current !== owner) {
            clearDraft();
            newAgentConversation();
        }
        previousOwner.current = owner;
    }, [owner, clearDraft, newAgentConversation]);

    useEffect(() => {
        clearTools();
        previousScrollTopRef.current = 0;
        awayFromLatestRef.current = false;
        scrollingAwayFromLatestRef.current = false;
        touchScrollYRef.current = undefined;
        setAwayFromLatest(false);
        setComposerExpanded(true);
    }, [agent.conversationId, clearTools]);

    useEffect(() => {
        const wasLoading = conversationWasLoadingRef.current;
        conversationWasLoadingRef.current = agent.conversationLoading;
        const element = conversationScrollRef.current;
        if (!element || agent.conversationLoading || !agent.messages.length) return;
        if (wasLoading) {
            awayFromLatestRef.current = false;
            setAwayFromLatest(false);
            setComposerExpanded(true);
        }
        const content = element.querySelector<HTMLElement>('[data-testid="creative-message-list"]');
        if (!content) return;
        const settle = () => {
            if (awayFromLatestRef.current) return;
            element.scrollTop = element.scrollHeight;
            previousScrollTopRef.current = element.scrollTop;
        };
        const resizeObserver = new ResizeObserver(settle);
        resizeObserver.observe(content);
        const frame = window.requestAnimationFrame(settle);
        return () => {
            window.cancelAnimationFrame(frame);
            resizeObserver.disconnect();
        };
    }, [agent.conversationId, agent.conversationLoading, agent.messages.length]);

    const openConversation = (id: string) => {
        navigationConversationRef.current = id;
        router.push(createConversationHref(id));
        clearDraft();
        void openAgentConversation(id).catch((error) => {
            message.error(error instanceof Error ? error.message : "打开对话失败");
            router.replace("/create");
        });
    };

    const newConversation = () => {
        navigationConversationRef.current = undefined;
        clearDraft();
        newAgentConversation();
        router.replace("/create");
    };

    const submit = async () => {
        if (toolsBusy) return;
        if (unavailable || invalidTool || needsRebind) {
            message.warning("引用失效，请移除不可用图片并重新选择工具");
            return;
        }
        if (!prompt.trim()) {
            message.warning("请先描述你的创作需求");
            inputRef.current?.focus();
            return;
        }
        if (!smartPlanning && !selectedModelIds.length) {
            message.warning("请选择至少一个模型，或重新开启智能规划");
            return;
        }
        if (!agent.selectedAssetIds.length && !baselineId && results.length > 1 && !freshBrief) {
            message.warning("存在多个结果，请选择基准图，或明确说明独立新作");
            return;
        }
        if (explicitBaseline && !baseline) {
            message.warning("基准图不可用，请重新选择");
            return;
        }
        if (requestImages.length > referenceLimit) {
            message.warning(`当前模型一次最多引用 ${referenceLimit} 张图片，请移除多余图片`);
            return;
        }
        const count = requestedImageCount(prompt);
        const actual = generationPreferences.image?.count ?? 1;
        if (count !== undefined && count !== actual) {
            message.warning(`提示词要求 ${count} 张，当前参数为 ${actual} 张。请调整生成参数或提示词后再发送。${selectedModels.length > count ? "每个模型至少生成一张，请减少所选模型。" : ""}`);
            return;
        }
        const maskIntent = strictMaskIntent(prompt);
        if ((strictMask || maskIntent) && selectedModels.length > 1) {
            message.warning("严格蒙版仅支持单个生图模型，请减少所选模型后再发送。");
            return;
        }
        if (strictMask && maskIntent === false) {
            message.warning("提示词已取消严格蒙版，请关闭严格蒙版或修改提示词后再发送。");
            return;
        }
        const revision = ++promptRevisionRef.current;
        try {
            if (room && (agent.selectedAssetIds.length !== 2 || agent.selectedAssetIds[1] !== room)) {
                message.warning("房间引用已变化，请取消套用后重新选择");
                return;
            }
            const requestText = strictMask ? `${prompt}\n严格保护选区外像素，保持原尺寸。` : prompt;
            const preferences = { ...generationPreferences, mode: "image" as const, ...(count !== undefined ? { image: { ...generationPreferences.image, count } } : {}) };
            const assetIds = requestImages.map((asset) => asset.id);
            if (
                await agent.submit(requestText, {
                    selection: draftSelection,
                    roomAssetId: room,
                    publicPrompt: publicCreativeAssetPrompt(requestText),
                    assetIds,
                    ...(!smartPlanning && selectedModelIds.length ? { modelIds: selectedModelIds } : {}),
                    ...(Object.keys(preferences).length ? { preferences } : {}),
                })
            ) {
                if (promptRevisionRef.current === revision) {
                    clearDraft();
                }
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材上传失败");
        }
    };

    const retryRound = async (assistantMessage: CreativeMessage, run?: CreativeAgentRun) => {
        try {
            if (!run && assistantMessage.runId) run = await getCreativeAgentRun(assistantMessage.runId);
            if (!run) return await agent.retrySubmission(assistantMessage.id);
            const retryableTasks = run.tasks.filter((task) => task.status === "failed" || task.status === "needs_review");
            if (retryableTasks.length) {
                await agent.retryTasks(
                    run.id,
                    retryableTasks.map((task) => task.id),
                );
                return true;
            }
            await agent.retryRun(run.id);
            return true;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重试失败");
            return false;
        }
    };

    const adjustQualityReview = (userMessage: CreativeMessage, run?: CreativeAgentRun) => {
        clearTools();
        updatePrompt(run?.prompt?.trim() || userMessage.content);
        agent.restoreAttachments((run?.referencedAssetIds || []).filter((id) => agent.assets.some((asset) => asset.id === id && asset.type === "image")));
        window.requestAnimationFrame(() => inputRef.current?.focus());
        message.info("已恢复原要求和参考图片，请调整后重新生成");
    };

    const uploadAttachments = async (files: File[], successMessage?: string) => {
        if (agent.selectedAssets.length + files.length > referenceLimit) {
            message.warning(`一次最多引用 ${referenceLimit} 张图片，请减少本次添加的图片`);
            return [] as CreativeAsset[];
        }
        const unsupported = files.find((file) => !file.type.startsWith("image/") || !isCreativeUploadMimeType(file.type));
        if (unsupported) {
            message.error(`${unsupported.name} 不是支持的图片格式`);
            return [] as CreativeAsset[];
        }
        const oversized = files.find((file) => file.size > CREATIVE_UPLOAD_MAX_BYTES);
        if (oversized) {
            message.error(`${oversized.name} 超过 20MB`);
            return [] as CreativeAsset[];
        }
        try {
            promptRevisionRef.current++;
            const items = await agent.uploadAttachments(files);
            if (items.length) message.success(successMessage || `已添加 ${items.length} 份素材`);
            return items;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "素材上传失败");
            return [] as CreativeAsset[];
        }
    };

    const usePublicPrompt = (value: string) => {
        updatePrompt(value);
        window.requestAnimationFrame(() => inputRef.current?.focus());
        message.success("已填入公开提示词");
    };

    const optimizeCurrentPrompt = async () => {
        const source = promptValueRef.current;
        if (!hasBody(source) || optimizingRef.current) return;
        const revision = promptRevisionRef.current;
        const contextRevision = optimizationContextRevision.current;
        optimizingRef.current = true;
        setOptimizingPrompt(true);
        try {
            const optimized = await optimizePrompt({
                requestId: `prompt-${crypto.randomUUID()}`,
                prompt: source.trim(),
                mode: creationMode,
                context: {
                    tool: room ? "套用房间" : tool?.name,
                    references: room ? ["商品", "场景"] : requestImages.map((asset, index) => tool?.roles?.[index] || (asset.sourceRunId && asset.sourceRunId !== "upload" ? "基准图" : "未指定")),
                    continuation: !!room || (selectedImageAssets.length ? selectedImageAssets.some((asset) => asset.sourceRunId && asset.sourceRunId !== "upload") : !!baseline && !freshBrief),
                    hasSelection: !!draftSelection,
                    strictMask: strictMask || strictMaskIntent(source) === true,
                    image: requestedPreferences.image,
                },
            });
            if (promptRevisionRef.current !== revision || contextRevision !== optimizationContextRevision.current) {
                message.info("输入内容已变化，未覆盖当前提示词");
                return;
            }
            updatePrompt(optimized);
            setUndoPrompt(source);
            window.requestAnimationFrame(() => inputRef.current?.focus());
            message.success("提示词已优化");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "提示词优化失败");
        } finally {
            optimizingRef.current = false;
            setOptimizingPrompt(false);
        }
    };

    const importReferenceMedia = async (input: { url: string; mimeType?: string; fileStem: string }) => {
        try {
            const response = await fetch(input.url);
            if (!response.ok) throw new Error("读取参考素材失败");
            const blob = await response.blob();
            const mimeType = blob.type || input.mimeType || "";
            if (!mimeType.startsWith("image/") || !isCreativeUploadMimeType(mimeType)) throw new Error("该文件不是支持的参考图片");
            const extension = mimeType.split("/")[1]?.replace("jpeg", "jpg") || "png";
            const referenced = await uploadAttachments([new File([blob], `${input.fileStem}.${extension}`, { type: mimeType })], "已引用到 Agent 输入框");
            if (referenced.length) window.requestAnimationFrame(() => inputRef.current?.focus());
        } catch (error) {
            message.error(error instanceof Error ? error.message : "引用素材失败");
        }
    };

    const usePublicImage = async (item: PublicGalleryItem) => {
        const preview = item.preview;
        if (!preview || preview.mediaType !== "image") return;
        await importReferenceMedia({ url: preview.url, mimeType: preview.mimeType, fileStem: item.slug });
    };

    const useRecentAsset = async (asset: CreateOverviewAsset) => {
        if (asset.kind !== "image") {
            message.warning("图片创作入口只支持引用图片");
            return;
        }
        await importReferenceMedia({ url: asset.url, fileStem: asset.id });
    };

    const toggleModel = (model: (typeof modelOptions)[number]) => {
        const next = selectedModelIds.includes(model.id) ? selectedModelIds.filter((id) => id !== model.id) : [...selectedModelIds, model.id];
        setSelectedModelIds(next);
        setSmartPlanning(next.length === 0);
        window.requestAnimationFrame(() => inputRef.current?.focus());
    };

    const changeGenerationPreference = (_capability: "image" | "video" | "audio", patch: Record<string, string | number | boolean>) => {
        setRequestedPreferences((current) => ({ ...current, mode: "image", image: { ...current.image, ...patch } }));
    };

    const removeAttachment = (id: string) => {
        promptRevisionRef.current++;
        setStrictMask(false);
        const currentAssetIds = agent.selectedAssetIds;
        const nextAssetIds = currentAssetIds.filter((assetId) => assetId !== id);
        const nextPrompt = remapCreativeAssetReferences(tool?.ids.includes(id) && tool.filled === promptValueRef.current ? tool.before : promptValueRef.current, [...agent.assets, ...agent.selectedAssets], currentAssetIds, nextAssetIds);
        agent.removeAttachment(id);
        if (nextPrompt !== promptValueRef.current) updatePrompt(nextPrompt);
    };

    const toggleReferencedAsset = (id: string): boolean => {
        if (!agent.selectedAssetIds.includes(id) && !agent.assets.some((asset) => asset.id === id && asset.type === "image" && validImage(asset))) {
            message.warning("图片不可用，请重新选择");
            return false;
        }
        promptRevisionRef.current++;
        const currentAssetIds = agent.selectedAssetIds;
        if (currentAssetIds.includes(id)) setStrictMask(false);
        if (!currentAssetIds.includes(id) && currentAssetIds.length >= referenceLimit) {
            message.warning(`一次最多引用 ${referenceLimit} 张图片`);
            return false;
        }
        const nextAssetIds = currentAssetIds.includes(id) ? currentAssetIds.filter((assetId) => assetId !== id) : [...currentAssetIds, id];
        const nextPrompt = remapCreativeAssetReferences(tool?.ids.includes(id) && tool.filled === promptValueRef.current ? tool.before : promptValueRef.current, [...agent.assets, ...agent.selectedAssets], currentAssetIds, nextAssetIds);
        agent.toggleAsset(id);
        if (nextPrompt !== promptValueRef.current) updatePrompt(nextPrompt);
        return true;
    };

    const prepareShot = (id: string, view: string) => {
        if (view === "保存房间") {
            setRoomBase(id);
            return;
        }
        if (view === "系列图") {
            if (!smartPlanning && selectedModelIds.length !== 1) {
                message.warning("系列图请选一个图片模型或智能规划");
                return;
            }
            if (toolsBusy || agent.selectedAssetIds.length || hasBody(promptValueRef.current)) {
                message.warning("请先处理当前任务、输入和引用");
                return;
            }
            setSeries(id);
            return;
        }
        if (toolsBusy || hasBody(promptValueRef.current) || agent.selectedAssetIds.some((value) => value !== id)) {
            message.warning("请先处理当前输入或其他引用，再选择基准图视角");
            return;
        }
        fillTool("换角度", seriesPrompt(view), id);
    };

    const setAwayFromLatestState = (away: boolean) => {
        if (away === awayFromLatestRef.current) return;
        awayFromLatestRef.current = away;
        setAwayFromLatest(away);
    };

    const updateConversationScrollState = (element: HTMLElement) => {
        const scrollTop = element.scrollTop;
        const distanceFromLatest = Math.max(0, element.scrollHeight - element.clientHeight - scrollTop);
        const transition = creativeConversationScrollTransition({
            scrollTop,
            previousScrollTop: previousScrollTopRef.current,
            distanceFromLatest,
            userScrollingAway: scrollingAwayFromLatestRef.current,
        });
        if (Math.abs(scrollTop - previousScrollTopRef.current) > 3) scrollingAwayFromLatestRef.current = false;
        previousScrollTopRef.current = scrollTop;
        if (transition === "collapse") {
            setAwayFromLatestState(true);
            setComposerExpanded(false);
        } else if (transition === "expand") {
            scrollingAwayFromLatestRef.current = false;
            setAwayFromLatestState(false);
            setComposerExpanded(true);
        }
    };

    const scrollToLatest = () => {
        scrollingAwayFromLatestRef.current = false;
        awayFromLatestRef.current = false;
        setAwayFromLatest(false);
        setComposerExpanded(true);
        const element = conversationScrollRef.current;
        if (!element) return;
        previousScrollTopRef.current = element.scrollTop;
        const settle = (behavior: ScrollBehavior = "smooth") => element.scrollTo({ top: element.scrollHeight, behavior });
        const resizeObserver = new ResizeObserver(() => settle("auto"));
        resizeObserver.observe(element);
        window.requestAnimationFrame(() => {
            settle();
            window.requestAnimationFrame(() => settle());
            window.setTimeout(() => {
                settle("auto");
                resizeObserver.disconnect();
            }, 500);
        });
    };

    const composerCompact = showConversation && awayFromLatest && !composerExpanded;
    useLayoutEffect(() => {
        const host = composerHostRef.current;
        if (!host) return;
        const next = host.getBoundingClientRect();
        const previous = composerLayoutRef.current;
        if (previous && (Math.abs(previous.top - next.top) > 1 || Math.abs(previous.left - next.left) > 1)) {
            host.animate([{ transform: `translate(${previous.left - next.left}px, ${previous.top - next.top}px)` }, { transform: "translate(0, 0)" }], { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" });
        }
        composerLayoutRef.current = next;
    }, [showConversation]);
    const imageAssets = agent.assets.filter((asset) => asset.type === "image");
    const selectedImageAssets = agent.selectedAssets.filter((asset) => asset.type === "image");
    const selectedImageAssetIds = selectedImageAssets.map((asset) => asset.id);
    const validImage = (asset: CreativeAsset) => asset.status === "ready" && !!(asset.serverUrl || asset.remoteUrl) && !failedImages.includes(asset.id);
    const unavailable = agent.selectedAssetIds.length !== selectedImageAssets.length || !selectedImageAssets.every(validImage);
    const selectionImage = strictMask && !unavailable && selectedImageAssets.length === 1 ? selectedImageAssets[0] : undefined;
    const draftSelection = selectionImage && selection?.baselineAssetId === selectionImage.id ? selection : undefined;
    useEffect(() => {
        if (selection && !draftSelection) setSelection(undefined);
    }, [selection, draftSelection]);
    const results = imageAssets.filter((asset) => {
        const run = asset.sourceRunId && agent.runDetails[asset.sourceRunId];
        return run && run.status === "completed" && run.assetIds.includes(asset.id) && validImage(asset);
    });
    const baseline = baselineId ? results.find((asset) => asset.id === baselineId) : results.length === 1 && !agent.hasOlderMessages ? results[0] : undefined;
    const freshBrief = isIndependentEcommerceCreation(prompt);
    const explicitBaseline = baselineId && !agent.selectedAssetIds.length && !freshBrief;
    const requestImages = explicitBaseline && baseline ? [baseline] : selectedImageAssets;
    const openMessage = agent.messages.findLast((item) => item.role === "assistant" && item.status === "running");
    const openRun = openMessage?.runId ? agent.runDetails[openMessage.runId] : undefined;
    const paused = openRun?.status === "paused" ? openRun : undefined;
    const resuming = Object.values(agent.runDetails).some((run) => run.status === "planning" || run.status === "running");
    function submissionBlockReason() {
        if (agent.sending) return;
        if (agent.conversationLoading) return "正在加载对话";
        if (resuming) return "正在连接上一轮任务";
        if (!openMessage) return;
        if (!paused) return "暂时无法确认上一轮状态，请刷新后再试。";
        if (paused.cancellation) return "取消尚未确认，请再次结束本轮。";
        if (paused.ecommerceReferenceReview || paused.ecommerceSceneSelection || paused.imageProcessingRecovery || paused.canCheckStatus) return "请先在上方处理暂停的任务，或结束本轮。";
        return "上一轮已暂停。结束本轮后可发送新要求，草稿会保留。";
    }
    const blockedReason = submissionBlockReason();
    const toolsBusy = agent.sending || Boolean(blockedReason);
    // Submission itself replaces local references and can create a conversation. Only invalidate optimization here, not the pending submit's draft cleanup.
    useEffect(() => {
        optimizationContextRevision.current++;
        setUndoPrompt(undefined);
    }, [agent.conversationId, agent.selectedAssetIds, tool, strictMask, draftSelection, baselineId, room, requestedPreferences.image, failedImages]);
    const invalidTool = tool && (unavailable || tool.ids.some((id, i) => selectedImageAssetIds[i] !== id));
    useEffect(() => {
        if (!invalidTool || toolsBusy) return;
        setTool(undefined);
        setNeedsRebind(true);
        message.warning("引用已变化，请重新选择工具或确认改用普通输入");
    }, [invalidTool, toolsBusy, message]);
    const canUseSingleModel = smartPlanning || selectedModelIds.length === 1;
    const tools = creationTools({ busy: toolsBusy || unavailable || !!room, images: selectedImageAssets.length, results: results.length, baseline: !!baseline, canUseSingleModel });

    function fillTool(name: string, text: string, base?: string, roles?: string[]) {
        const before = tool && tool.filled === promptValueRef.current ? tool.before : promptValueRef.current;
        const filled = hasBody(before) ? `${before}\n${text}` : text;
        if (filled.length > 4000) {
            message.warning("草稿超过 4000 字，请先精简正文");
            return;
        }
        const added = base && !agent.selectedAssetIds.includes(base) ? base : undefined;
        if (added && !toggleReferencedAsset(added)) return;
        setNeedsRebind(false);
        setTool({ name, roles, ids: added ? [added] : selectedImageAssetIds, added: added || (tool?.added && selectedImageAssetIds.includes(tool.added) ? tool.added : undefined), before, filled });
        updatePrompt(filled);
        window.requestAnimationFrame(() => inputRef.current?.focus());
    }
    function cancelTool() {
        if (!tool) return;
        setTool(undefined);
        if (tool.added && agent.selectedAssetIds.includes(tool.added)) removeAttachment(tool.added);
        if (prompt === tool.filled) updatePrompt(tool.before);
    }
    function chooseTool(name: string) {
        if (name === "选择基准图") return setPickingBase(true);
        if (name === "保存房间" && baseline) return prepareShot(baseline.id, name);
        if (name === "系列生图" && baseline) return prepareShot(baseline.id, "系列图");
        if (name === "换角度" || name === "多角度拍摄") return setPickingAngle(name);
        if (isReferenceTool(name)) return setReferenceTool(name);
        const draft = Object.entries(drafts).find(([key]) => name === key);
        if (draft) fillTool(name, draft[1], selectedImageAssets.length ? undefined : baseline?.id);
    }
    const composer = (
        <CreativeComposer
            inputRef={inputRef}
            value={prompt}
            busy={agent.sending}
            blockedReason={blockedReason}
            ending={Boolean(paused && endingRunId === paused.id)}
            onEndRound={
                paused && !resuming && !agent.conversationLoading
                    ? async () => {
                          setEndingRunId(paused.id);
                          try {
                              await agent.cancel(paused.id);
                          } catch (error) {
                              message.error(error instanceof Error ? error.message : "结束本轮失败，请稍后再试");
                          } finally {
                              setEndingRunId(undefined);
                          }
                      }
                    : undefined
            }
            optimizing={optimizingPrompt}
            centered={!showConversation}
            onChange={updatePrompt}
            onOptimize={() => void optimizeCurrentPrompt()}
            onSubmit={() => void submit()}
            onCancel={() => void agent.cancel().catch((error) => message.error(error instanceof Error ? error.message : "停止任务失败"))}
            attachments={selectedImageAssets}
            tools={tools}
            onTool={chooseTool}
            onPreviewError={(id) => {
                setReferenceTool(undefined);
                setPickingAngle(undefined);
                setFailedImages((current) => [...current, id]);
                message.warning("图片加载失败，请移除后重新选择");
            }}
            accessories={
                <>
                    {owner && (
                        <EcommerceTools
                            key={`tools:${owner}:${agent.conversationId}`}
                            agent={agent}
                            prompt={prompt}
                            close={() => setRoomBase(undefined)}
                            fill={(value, id) => {
                                setRoom(id);
                                setNeedsRebind(false);
                                setTool(undefined);
                                setStrictMask(false);
                                updatePrompt(value);
                            }}
                        />
                    )}
                    {!toolsBusy && (strictMask || (selectedImageAssets.length === 1 && !unavailable && canUseSingleModel)) && (
                        <Button
                            size="small"
                            type={strictMask ? "primary" : "default"}
                            aria-pressed={strictMask}
                            title="可提前框选，发送后确认修改区域，保留原图尺寸和框外像素"
                            onClick={() => {
                                promptRevisionRef.current++;
                                setStrictMask(!strictMask);
                            }}
                        >
                            严格蒙版
                        </Button>
                    )}
                    {!toolsBusy && selectionImage && canUseSingleModel && (
                        <DraftSelectionButton
                            key={selectionImage.id}
                            id={selectionImage.id}
                            url={selectionImage.serverUrl || selectionImage.remoteUrl!}
                            value={draftSelection}
                            onChange={(value) => {
                                promptRevisionRef.current++;
                                setSelection(value);
                            }}
                        />
                    )}
                    {undoPrompt !== undefined && !optimizingPrompt && (
                        <Button size="small" onClick={() => updatePrompt(undoPrompt)}>
                            撤销优化
                        </Button>
                    )}
                    {!toolsBusy && needsRebind && (
                        <Button size="small" danger onClick={() => setNeedsRebind(false)}>
                            解除绑定，改用普通输入
                        </Button>
                    )}
                    {!toolsBusy && tool && !invalidTool && (
                        <Button size="small" onClick={cancelTool} aria-label="取消工具">
                            {tool.name} ×
                        </Button>
                    )}
                    {!hasBody(prompt) && !!tools.length && (
                        <div role="group" aria-label="推荐工具" className="flex flex-wrap items-center gap-1">
                            {baseline && !selectedImageAssets.length && (
                                <Image
                                    width={30}
                                    height={30}
                                    alt="当前基准图"
                                    className="rounded-md object-cover"
                                    src={imagePreviewUrl(baseline.serverUrl || baseline.remoteUrl || "", 320)}
                                    onError={() => {
                                        setFailedImages((current) => [...current, baseline.id]);
                                        message.warning("基准图不可用，请重新选择");
                                    }}
                                />
                            )}
                            {tools.map((name) => (
                                <Button key={name} size="small" type="text" className="!text-xs" onClick={() => chooseTool(name)}>
                                    {name}
                                </Button>
                            ))}
                        </div>
                    )}
                </>
            }
            models={modelOptions}
            selectedModels={selectedModels}
            smartPlanning={smartPlanning}
            generationPreferences={generationPreferences}
            uploading={agent.uploading}
            compact={composerCompact}
            onExpand={() => {
                setComposerExpanded(true);
                window.requestAnimationFrame(() => inputRef.current?.focus());
            }}
            onRemoveAttachment={removeAttachment}
            onToggleModel={toggleModel}
            onClearModels={() => {
                setSelectedModelIds([]);
                setSmartPlanning(true);
            }}
            onToggleSmartPlanning={() => {
                setSmartPlanning((enabled) => {
                    if (!enabled) setSelectedModelIds([]);
                    return !enabled;
                });
            }}
            onChangeGenerationPreference={changeGenerationPreference}
            onAttachment={() => attachmentInputRef.current?.click()}
            onPasteImages={(files) => void uploadAttachments(files)}
            referenceAssets={imageAssets}
            selectedAssetIds={selectedImageAssetIds}
            onReferenceAsset={(id) => agent.selectedAssetIds.includes(id) || toggleReferencedAsset(id)}
        />
    );

    const historyPanel = (
        <div className="flex h-full min-h-0 flex-col bg-white dark:bg-[#181b20]">
            <div className="hidden h-14 shrink-0 items-center gap-2 border-b border-[#eceef1] px-4 lg:flex dark:border-[#2b3036]">
                <History className="size-4 text-[#5b61cf] dark:text-[#b4b7ff]" />
                <h2 className="min-w-0 flex-1 text-sm font-semibold text-[#20242a] dark:text-[#f3f5f7]">创作历史</h2>
                <Button type="text" shape="circle" icon={<X className="size-4" />} onClick={() => setHistoryOpen(false)} aria-label="关闭创作历史" title="关闭创作历史" />
            </div>
            <div className="min-h-0 flex-1">
                <CreativeConversationList
                    items={agent.conversations}
                    activeId={agent.conversationId}
                    loading={agent.historyLoading}
                    hasMore={agent.historyHasMore}
                    loadingMore={agent.historyLoadingMore}
                    onLoadMore={() => void agent.loadMoreConversations()}
                    onNew={() => {
                        newConversation();
                        if (screens.lg !== true) setHistoryOpen(false);
                    }}
                    onOpen={(id) => {
                        openConversation(id);
                        if (screens.lg !== true) setHistoryOpen(false);
                    }}
                    onRename={async (id, title) => {
                        try {
                            await agent.renameConversation(id, title);
                            message.success("标题已更新");
                        } catch (error) {
                            message.error(error instanceof Error ? error.message : "修改标题失败");
                            throw error;
                        }
                    }}
                    onDelete={async (ids) => {
                        try {
                            await agent.deleteConversations(ids);
                            message.success(ids.length > 1 ? `已删除 ${ids.length} 条对话` : "对话已删除");
                        } catch (error) {
                            message.error(error instanceof Error ? error.message : "删除对话失败");
                            throw error;
                        }
                    }}
                />
            </div>
        </div>
    );

    return (
        <main className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[linear-gradient(180deg,#ffffff_0%,#fcfdff_100%)] text-[#20242a] dark:bg-[linear-gradient(180deg,#111316_0%,#12151a_100%)] dark:text-[#f3f5f7]">
            {pickingBase && (
                <Modal open title="选择基准图" footer={null} onCancel={() => setPickingBase(false)}>
                    <div className="grid max-h-[55vh] grid-cols-3 gap-3 overflow-auto">
                        {results.map((asset, i) => (
                            <button
                                type="button"
                                className="rounded-lg border p-1 hover:border-current"
                                key={asset.id}
                                onClick={() => {
                                    setBaselineId(asset.id);
                                    setPickingBase(false);
                                }}
                            >
                                <Image preview={false} src={imagePreviewUrl(asset.serverUrl || asset.remoteUrl || "", 320)} alt="" className="aspect-square object-contain" onError={() => setFailedImages((current) => [...current, asset.id])} />
                                结果 {i + 1}
                            </button>
                        ))}
                    </div>
                </Modal>
            )}
            {pickingAngle && (
                <Modal open title={pickingAngle} footer={null} onCancel={() => setPickingAngle(undefined)}>
                    <div className="flex flex-wrap gap-2">
                        {seriesViews.slice(0, 3).map((view) => (
                            <Button
                                key={view}
                                onClick={() => {
                                    fillTool(pickingAngle, seriesPrompt(view), selectedImageAssets.length ? undefined : baseline?.id);
                                    setPickingAngle(undefined);
                                }}
                            >
                                {view}
                            </Button>
                        ))}
                    </div>
                </Modal>
            )}
            {referenceTool && !unavailable && selectedImageAssets.length >= 2 && (
                <ReferenceRoles
                    key={selectedImageAssetIds.join(":")}
                    title={referenceTool}
                    images={selectedImageAssets}
                    close={() => setReferenceTool(undefined)}
                    fill={(text, roles) => {
                        fillTool(referenceTool, text, undefined, roles);
                        setReferenceTool(undefined);
                    }}
                />
            )}
            {owner && agent.conversationId && (
                <EcommerceSeries
                    key={`${owner}:${agent.conversationId}`}
                    owner={owner}
                    conversation={agent.conversationId}
                    agent={agent}
                    base={series}
                    close={() => setSeries(undefined)}
                    model={smartPlanning ? "" : selectedModelIds[0]}
                    image={generationPreferences.image}
                />
            )}
            {roomBase && <EcommerceTools key={roomBase} base={roomBase} agent={agent} prompt={prompt} close={() => setRoomBase(undefined)} fill={updatePrompt} />}
            {room && (
                <Button
                    onClick={() => {
                        setRoom(undefined);
                        removeAttachment(room);
                    }}
                >
                    取消套用房间
                </Button>
            )}
            <div className="flex min-h-0 flex-1">
                {historyOpen && screens.lg ? <aside className="h-full min-h-0 w-[min(280px,24vw)] shrink-0 border-r border-[#eceef1] dark:border-[#2b3036]">{historyPanel}</aside> : null}
                <div className="relative flex min-w-0 flex-1 flex-col">
                    <div className="pointer-events-none absolute right-3 top-3 z-30 flex items-center gap-0.5 sm:right-5" data-testid="creative-page-tools">
                        {hasConversation ? (
                            <Button
                                type="text"
                                shape="circle"
                                className="pointer-events-auto !size-9 !min-w-9 !text-[#68727e] hover:!bg-[#f1f3f5] hover:!text-[#20242a] dark:!text-[#aab2bc] dark:hover:!bg-[#262b31] dark:hover:!text-white"
                                icon={<Plus className="size-4" />}
                                onClick={newConversation}
                                aria-label="新建对话"
                                title="新建对话"
                            />
                        ) : null}
                        <Button
                            type="text"
                            shape="circle"
                            className={
                                historyOpen
                                    ? "pointer-events-auto !size-9 !min-w-9 !bg-[#eeeeff] !text-[#565ccb] dark:!bg-[#2c2e4b] dark:!text-[#b8bbff]"
                                    : "pointer-events-auto !size-9 !min-w-9 !text-[#68727e] hover:!bg-[#f1f3f5] hover:!text-[#20242a] dark:!text-[#aab2bc] dark:hover:!bg-[#262b31] dark:hover:!text-white"
                            }
                            icon={<History className="size-4" />}
                            onClick={() => {
                                setHistoryOpen((current) => !current);
                                setAssetsOpen(false);
                            }}
                            aria-label={historyOpen ? "关闭创作历史" : "打开创作历史"}
                            aria-expanded={historyOpen}
                            title="创作历史"
                        />
                        <Button
                            type="text"
                            shape="circle"
                            icon={<FolderOpen className="size-4" />}
                            className={
                                assetsOpen
                                    ? "pointer-events-auto !size-9 !min-w-9 !bg-[#eeeeff] !text-[#565ccb] dark:!bg-[#2c2e4b] dark:!text-[#b8bbff]"
                                    : "pointer-events-auto !size-9 !min-w-9 !text-[#68727e] hover:!bg-[#f1f3f5] hover:!text-[#20242a] dark:!text-[#aab2bc] dark:hover:!bg-[#262b31] dark:hover:!text-white"
                            }
                            onClick={() => {
                                setAssetsOpen((current) => !current);
                                setHistoryOpen(false);
                            }}
                            aria-label={assetsOpen ? "关闭资产面板" : "打开资产面板"}
                            aria-expanded={assetsOpen}
                            title="资产"
                        />
                    </div>

                    <section
                        ref={conversationScrollRef}
                        data-testid="creative-conversation-scroll"
                        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
                        onScroll={(event) => updateConversationScrollState(event.currentTarget)}
                        onWheelCapture={(event) => {
                            if (event.deltaY < 0) scrollingAwayFromLatestRef.current = true;
                            else if (event.deltaY > 0) scrollingAwayFromLatestRef.current = false;
                        }}
                        onTouchStart={(event) => {
                            touchScrollYRef.current = event.touches[0]?.clientY;
                        }}
                        onTouchMove={(event) => {
                            const nextY = event.touches[0]?.clientY;
                            const previousY = touchScrollYRef.current;
                            if (nextY === undefined || previousY === undefined) return;
                            if (nextY > previousY) scrollingAwayFromLatestRef.current = true;
                            else if (nextY < previousY) scrollingAwayFromLatestRef.current = false;
                            touchScrollYRef.current = nextY;
                        }}
                        onTouchEnd={() => {
                            touchScrollYRef.current = undefined;
                        }}
                        onKeyDownCapture={(event) => {
                            if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) scrollingAwayFromLatestRef.current = true;
                            else if (["ArrowDown", "PageDown", "End"].includes(event.key) || event.key === " ") scrollingAwayFromLatestRef.current = false;
                        }}
                    >
                        {showConversation ? (
                            <SubmittedSelection.Provider value={agent.submittedSelection}>
                                <CreativeMessages
                                    messages={agent.messages}
                                    assets={imageAssets}
                                    loading={agent.conversationLoading}
                                    runDetails={agent.runDetails}
                                    onRetryMessage={retryRound}
                                    onAdjustRequest={adjustQualityReview}
                                    onRegenerateFullImage={agent.retryRun}
                                    onRecoverReference={agent.recoverReference}
                                    onCheckStatus={agent.checkStatus}
                                    onResumeImageProcessing={agent.resumeImageProcessing}
                                    onEnhancementComplete={agent.refreshAssets}
                                    selectedAssetIds={selectedImageAssetIds}
                                    onShot={prepareShot}
                                    onToggleAsset={toggleReferencedAsset}
                                    hasOlder={agent.hasOlderMessages}
                                    olderLoading={agent.olderMessagesLoading}
                                    onLoadOlder={() => void agent.loadOlderMessages().catch((error) => message.error(error instanceof Error ? error.message : "读取历史消息失败"))}
                                    followLatest={!awayFromLatest}
                                />
                            </SubmittedSelection.Provider>
                        ) : (
                            <div className="mx-auto flex min-h-full w-full min-w-0 max-w-[1240px] flex-col items-center px-2.5 pb-3 pt-5 sm:px-8 sm:pb-8 sm:pt-14 lg:pt-[10vh]">
                                <div className="text-center">
                                    <h1 className="text-[23px] font-semibold leading-tight sm:text-[31px]">{siteTitle} 图片创作</h1>
                                    <p className="mt-2 text-sm text-[#8b949f] dark:text-[#7f8996]">描述想生成或修改的图片</p>
                                </div>
                                <div ref={composerHostRef} data-testid="creative-composer-dock" data-compact="false" className="mt-5 w-full sm:mt-8">
                                    {composer}
                                </div>
                                <CreateWorkbenchOverview onUseAsset={useRecentAsset} />
                                <CreateInspirationGallery onUsePrompt={usePublicPrompt} onUseImage={usePublicImage} />
                            </div>
                        )}
                    </section>

                    {showConversation ? (
                        <div
                            ref={composerHostRef}
                            data-testid="creative-composer-dock"
                            data-compact={composerCompact ? "true" : "false"}
                            className={cn("relative shrink-0", composerCompact && "pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-transparent")}
                        >
                            {awayFromLatest ? (
                                <Button
                                    type="text"
                                    icon={<ChevronsDown className="size-4" />}
                                    className="!pointer-events-auto !absolute !-top-11 !left-1/2 !z-20 !h-9 !-translate-x-1/2 !rounded-lg !border !border-[#e1e5e9] !bg-white !px-3 !text-sm !font-medium !text-[#596572] !shadow-[0_6px_20px_rgba(32,36,42,0.08)] hover:!bg-[#f4f6f8] hover:!text-[#20242a] dark:!border-[#343a42] dark:!bg-[#1c2025] dark:!text-[#b7c0ca] dark:!shadow-black/25 dark:hover:!bg-[#272c33] dark:hover:!text-white"
                                    onClick={scrollToLatest}
                                >
                                    回到底部
                                </Button>
                            ) : null}
                            {composer}
                        </div>
                    ) : null}
                </div>
                <CreativeAssetsPanel
                    open={assetsOpen}
                    conversationId={agent.conversationId}
                    assets={imageAssets}
                    selectedAssetIds={selectedImageAssetIds}
                    onToggleAsset={toggleReferencedAsset}
                    onUsePrompt={(value) => {
                        updatePrompt(value);
                        window.requestAnimationFrame(() => inputRef.current?.focus());
                        message.success("已填入提示词");
                    }}
                    onClose={() => setAssetsOpen(false)}
                />
            </div>
            <input
                ref={attachmentInputRef}
                type="file"
                multiple
                accept="image/*"
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    event.target.value = "";
                    void uploadAttachments(files);
                }}
            />
            <Drawer title="创作历史" placement="right" size="min(92vw, 380px)" open={historyOpen && screens.lg !== true} onClose={() => setHistoryOpen(false)} styles={{ body: { padding: 0, overflow: "hidden" } }}>
                {screens.lg !== true ? historyPanel : null}
            </Drawer>
        </main>
    );
}
