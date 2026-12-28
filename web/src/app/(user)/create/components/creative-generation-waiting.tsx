"use client";

import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ecommerceProgressLabels, type CreativeMessage, type CreativeReferenceRecovery } from "@/lib/creative-runtime-contract";
import type { CreativeAgentRun, CreativeSceneSelection } from "@/services/api/creative";

import { creativeRunMode } from "./creative-run-presentation";
import { CreativeSceneSelectionPanel } from "./creative-scene-selection-panel";
import { CreativeReferenceReviewPanel } from "./creative-reference-review-panel";

const imageSteps = new Set<string>([...Object.values(ecommerceProgressLabels), "正在分析生图需求", "正在规划图片内容", "正在核对生图方案", "正在等待图片任务返回状态", "正在处理图片结果", "正在整理图片结果"]);
const imageStatusCopy = new Map([
    ["连接暂时中断，正在确认后台任务状态", "连接暂时中断，正在确认任务状态"],
    ["暂时无法确认实时状态，任务仍会在后台继续运行", "暂时无法确认图片任务状态"],
    ["任务仍在后台运行，正在恢复连接", "正在恢复任务连接"],
    ["连接已恢复，任务继续运行", "正在确认图片任务状态"],
    ["登录状态已失效，任务仍可能在后台运行；重新登录后可继续查看", "登录状态已失效，请重新登录后查看图片任务"],
    ["正在取消任务，等待子任务确认", "正在取消图片任务"],
    ["部分子任务取消状态尚未确认，可稍后再次取消", "部分图片任务的取消状态尚未确认"],
    ["正在检查原任务状态。", "正在确认图片任务状态"],
    ["正在继续原任务的图像处理。", "正在继续处理图片"],
    ["正在重新分析参考图片。", ecommerceProgressLabels.preparing_references],
    ["正在核对参考图片，继续这次创作。", ecommerceProgressLabels.preparing_references],
    ["已确认参考用途，继续这次创作。", "已确认参考用途，正在准备图片任务"],
    ["已确认修改位置，正在生成。", "正在准备图片选区"],
    ["正在重新生成图片…", "正在重新生成图片"],
    ["正在重新生成失败任务…", "正在重新生成图片"],
    ["正在重新分析并执行这次请求…", "正在重新分析生图需求"],
    ["正在优化生成结果", "正在优化生成结果"],
    ["检查完成，正在整理结果", "正在整理图片结果"],
    ["正在整理已完成的创作结果", "正在整理图片结果"],
]);

const LONG_WAIT_MESSAGES = ["主人，久等了，辛苦你再陪我一会儿，我一直在这里守着这次创作。", "主人，别担心，创作还在继续，不用重复发送，先放松一下，这里交给我守着吧。", "主人，作品正在慢慢雕琢，可能比平时久一点，但我没有离开。"] as const;

export function CreativeGenerationWaiting({
    run,
    message,
    onRegenerateFullImage,
    onRecoverReference,
    onCheckStatus,
    onResumeImageProcessing,
}: {
    run?: CreativeAgentRun;
    message: Pick<CreativeMessage, "content" | "createdAt">;
    onRegenerateFullImage?: (runId: string) => Promise<void>;
    onRecoverReference?: (runId: string, recovery: CreativeReferenceRecovery | CreativeSceneSelection) => Promise<void>;
    onCheckStatus?: (runId: string) => Promise<void>;
    onResumeImageProcessing?: (runId: string) => Promise<void>;
}) {
    const startedAt = run?.createdAt || message.createdAt;
    const active = !run || run.status === "planning" || run.status === "running";
    const [now, setNow] = useState(() => Date.now());
    const [checking, setChecking] = useState(false);
    const [checkError, setCheckError] = useState("");
    const checkingRef = useRef(false);
    const checkStatus = async () => {
        if (!run?.canCheckStatus || !onCheckStatus || checkingRef.current) return;
        checkingRef.current = true;
        setChecking(true);
        setCheckError("");
        try {
            await onCheckStatus(run.id);
        } catch (error) {
            setCheckError(error instanceof Error ? error.message : "暂时无法检查原任务状态，请重试。");
        } finally {
            checkingRef.current = false;
            setChecking(false);
        }
    };

    const resumeImageProcessing = async () => {
        if (!run?.imageProcessingRecovery?.canResume || !onResumeImageProcessing || checkingRef.current) return;
        checkingRef.current = true;
        setChecking(true);
        setCheckError("");
        try {
            await onResumeImageProcessing(run.id);
        } catch (error) {
            setCheckError(error instanceof Error ? error.message : "暂时无法继续图像处理，请重试。");
        } finally {
            checkingRef.current = false;
            setChecking(false);
        }
    };

    const regenerateFullImage = async () => {
        if (!run?.ecommerceSceneSelection || !onRegenerateFullImage || checkingRef.current) return;
        checkingRef.current = true;
        setChecking(true);
        setCheckError("");
        try {
            await onRegenerateFullImage(run.id);
        } catch (error) {
            setCheckError(error instanceof Error ? error.message : "暂时无法重新生成，请重试。");
        } finally {
            checkingRef.current = false;
            setChecking(false);
        }
    };

    useEffect(() => {
        if (!active) return;
        const update = () => setNow(Date.now());
        update();
        const timer = window.setInterval(update, 1000);
        return () => window.clearInterval(timer);
    }, [startedAt, active]);

    const elapsedSeconds = Math.max(0, Math.floor((now - startedAt - (run?.referenceWaitMs ?? 0)) / 1000));
    const reviewText = run?.status === "paused" ? run.tasks.find((task) => task.status === "needs_review" && task.error?.trim())?.error : undefined;
    const resourceRecovery = run?.status === "paused" ? run.imageProcessingRecovery : undefined;
    const copy = resourceRecovery
        ? resourceRecovery.message
        : run?.ecommerceReferenceReview && run.status === "paused"
          ? run.ecommerceReferenceReview.question
          : run?.ecommerceSceneSelection && run.status === "paused"
            ? run.ecommerceSceneSelection.action === "confirm_scene_selection"
                ? "请框选允许修改的区域。选区外保留原图像素，确认后才会生图。"
                : "这次创作尚未提交生图，可按原要求直接生成整张图片。"
            : creativeGenerationWaitingCopy({ mode: creativeRunMode(run), runStatus: run?.status, progressText: message.content, reviewText, elapsedSeconds });

    return (
        <div data-testid="creative-generation-waiting" className="mb-3 max-w-[520px] py-1 text-[#667085] dark:text-[#a0a9b4]">
            <div className="flex items-start gap-2.5">
                <Sparkles className={`mt-1 size-4 shrink-0 text-primary/75${active ? " animate-pulse" : ""}`} aria-hidden />
                <div className="min-w-0 flex-1">
                    <p className="text-sm leading-6 text-[#596474] dark:text-[#b0b8c2]" aria-live="polite">
                        {copy}
                    </p>
                    {active ? (
                        <p data-testid="creative-generation-elapsed" className="mt-0.5 text-[11px] tabular-nums leading-4 text-[#98a2b3] dark:text-[#7f8996]">
                            已等待 {formatCreativeWaitingTime(elapsedSeconds)}
                        </p>
                    ) : null}
                    {run?.status === "paused" && run.ecommerceSceneSelection?.action === "confirm_scene_selection" && onRecoverReference ? (
                        <CreativeSceneSelectionPanel key={run.id} runId={run.id} action={run.ecommerceSceneSelection} onConfirm={onRecoverReference} />
                    ) : null}
                    {run?.status === "paused" && run.ecommerceSceneSelection?.action === "regenerate_full_image" && onRegenerateFullImage ? (
                        <button type="button" disabled={checking} onClick={() => void regenerateFullImage()} className="mt-3 rounded-lg bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-60">
                            {checking ? "正在重新生成" : "按原要求重新生成"}
                        </button>
                    ) : null}
                    {run?.status === "paused" && run.ecommerceReferenceReview && onRecoverReference ? (
                        <CreativeReferenceReviewPanel key={`${run.id}:${run.ecommerceReferenceReview.reviewId}`} runId={run.id} review={run.ecommerceReferenceReview} onRecover={onRecoverReference} />
                    ) : null}
                    {run?.status === "paused" && run.canCheckStatus && onCheckStatus && !run.ecommerceReferenceReview && !run.ecommerceSceneSelection && !resourceRecovery ? (
                        <button type="button" disabled={checking} onClick={() => void checkStatus()} className="mt-3 rounded-lg bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-60">
                            {checking ? "正在检查" : "检查状态"}
                        </button>
                    ) : null}
                    {resourceRecovery?.canResume && onResumeImageProcessing ? (
                        <button type="button" disabled={checking} onClick={() => void resumeImageProcessing()} className="mt-3 rounded-lg bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-60">
                            {checking ? "正在继续" : "继续图像处理"}
                        </button>
                    ) : null}
                    {checkError ? (
                        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-300">
                            {checkError}
                        </p>
                    ) : null}
                </div>
            </div>
        </div>
    );
}

export function creativeGenerationWaitingCopy({
    mode,
    runStatus,
    progressText,
    reviewText,
    elapsedSeconds,
}: {
    mode?: "text" | "image" | "video" | "audio";
    runStatus?: CreativeAgentRun["status"];
    progressText: string;
    reviewText?: string;
    elapsedSeconds: number;
}) {
    const progress = progressText.trim();
    const review = reviewText?.trim();
    if (runStatus === "paused" && review) return review;
    if (runStatus === "paused") {
        if (imageSteps.has(progress) || imageStatusCopy.has(progress)) return "图片任务已暂停";
        if (progress && !/任务已暂停|任务仍在后台保存/.test(progress)) return progress;
        if (mode === "image") return "图片任务已暂停";
    }
    if (imageSteps.has(progress)) return progress;
    if (progress === "正在提交生图请求" && !runStatus) return progress;
    if (mode === "image") {
        if (progress.startsWith("正在处理「")) return ecommerceProgressLabels.generating_image;
        return imageStatusCopy.get(progress) || (runStatus === "planning" ? "正在分析生图需求" : "正在处理图片任务");
    }
    if (runStatus === "paused" || /任务已暂停/.test(progress)) return "主人，任务已经替你暂停，进度好好保存着，想继续时叫我就好。";
    if (/连接暂时中断|无法确认实时状态/.test(progress)) return "主人，连接刚刚有些不稳，不过任务仍在后台继续，我正在替你确认。";
    if (/连接已恢复|恢复连接/.test(progress)) return "主人，连接恢复啦，我会继续守着这次创作。";
    if (/检查完成|正在整理|创作结果/.test(progress)) return "主人，作品已经生成，我正在整理最后的细节，很快就能交到你手上。";

    const activeTask = /正在处理|上游处理中|创作任务|重新生成|正在优化/.test(progress);
    if (!activeTask && (runStatus === "planning" || /理解需求|方案已确定|创建任务/.test(progress))) return planningCopy(mode);

    const elapsedMinutes = Math.floor(Math.max(0, elapsedSeconds) / 60);
    if (elapsedMinutes === 0) {
        if (mode === "video") return "主人，镜头正在一帧帧铺开，我会在这里陪你等着。";
        if (mode === "audio") return "主人，声音正在一点点成形，我会替你仔细听好。";
        return "主人，灵感已经接住啦，我正在把它变成作品。";
    }
    if (elapsedMinutes === 1) return longWaitCopy(mode, false);
    return longWaitCopy(mode, true, LONG_WAIT_MESSAGES[(elapsedMinutes - 2) % LONG_WAIT_MESSAGES.length]);
}

function planningCopy(mode?: "text" | "video" | "audio") {
    if (mode === "video") return "主人，我已经抓住这个镜头啦，正在把节奏和画面串起来。";
    if (mode === "audio") return "主人，我先替你把声音的语气和节奏调到合适。";
    return "主人，我先帮你把想法理顺，很快就给你一版好内容。";
}

function longWaitCopy(mode: "text" | "video" | "audio" | undefined, veryLong: boolean, fallback: string = "") {
    if (veryLong) {
        if (mode === "video") return "主人，久等了，镜头还在一帧帧渲染，不用重复发送，我会替你稳稳守着。";
        if (mode === "audio") return "主人，声音还在细细校准，不用重复发送，我会替你稳稳守着。";
        return fallback;
    }
    if (mode === "video") return "主人，镜头还在慢慢铺开，再陪我一会儿，很快就好。";
    if (mode === "audio") return "主人，声音还在细细调校，再陪我一会儿，很快就好。";
    return "主人，文字还在认真打磨，再陪我一会儿，很快就好。";
}

export function formatCreativeWaitingTime(elapsedSeconds: number) {
    const totalSeconds = Math.max(0, Math.floor(elapsedSeconds));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if (hours) return `${hours}小时${minutes ? `${minutes}分` : ""}${seconds ? `${seconds}秒` : ""}`;
    if (minutes) return `${minutes}分${seconds ? `${seconds}秒` : ""}`;
    return `${seconds}秒`;
}
