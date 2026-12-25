"use client";

import { Button, Modal } from "antd";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { sceneBrushAlpha, validSceneBrush, type SceneStroke } from "@/lib/image-processing/scene-brush";
import { imagePreviewUrl, originalImageDownloadUrl } from "@/lib/media-image-url";
import type { CreativeAgentRun, CreativeSceneSelection } from "@/services/api/creative";
import { sceneSelectionPoint, sceneSelectionRegion, type SceneSelectionPoint } from "./creative-scene-selection";

const tools = { box: "框选", protect: "保护画笔", restore: "恢复画笔", pan: "平移" };
function MaskPreview({ alpha, width, height }: { alpha: Uint8Array; width: number; height: number }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const context = ref.current?.getContext("2d");
        if (!context) return;
        const pixels = context.createImageData(width, height);
        for (let i = 0; i < alpha.length; i++) pixels.data[i * 4 + 3] = 255 - alpha[i];
        context.putImageData(pixels, 0, 0);
        context.globalCompositeOperation = "source-in";
        context.fillStyle = getComputedStyle(context.canvas).color;
        context.fillRect(0, 0, width, height);
    }, [alpha, width, height]);
    return <canvas ref={ref} width={width} height={height} className="block h-full w-full text-edit-mask opacity-50" />;
}

type SelectionImage = { baselineAssetId: string; url: string; width: number; height: number };
export type DraftSelection = CreativeSceneSelection & { width: number; height: number };
export const SubmittedSelection = createContext<(DraftSelection & { runId: string }) | undefined>(undefined);

export function CreativeSceneSelectionPanel({
    runId,
    action,
    onConfirm,
}: {
    runId: string;
    action: Extract<CreativeAgentRun["ecommerceSceneSelection"], { action: "confirm_scene_selection" }>;
    onConfirm: (runId: string, selection: CreativeSceneSelection) => Promise<void>;
}) {
    const saved = useContext(SubmittedSelection);
    const initial = saved?.runId === runId && saved.baselineAssetId === action.baselineAssetId && saved.width === action.width && saved.height === action.height ? saved : undefined;
    return <SelectionEditor action={action} initial={initial} onConfirm={(value) => onConfirm(runId, value)} />;
}

export function DraftSelectionButton({ id, url, value, onChange }: { id: string; url: string; value?: DraftSelection; onChange: (value?: DraftSelection) => void }) {
    const [image, setImage] = useState<SelectionImage>();
    const [failed, setFailed] = useState(false);
    const prepare = async () => {
        const original = new Image();
        original.src = originalImageDownloadUrl(url);
        try {
            await original.decode();
        } catch {
            setFailed(true);
            return;
        }
        setFailed(false);
        setImage({ baselineAssetId: id, url, width: original.naturalWidth, height: original.naturalHeight });
    };
    return (
        <>
            <Button size="small" onClick={() => void prepare()}>
                {value ? "调整选区" : "预选修改位置"}
            </Button>
            {value && (
                <Button size="small" onClick={() => onChange()}>
                    清除选区
                </Button>
            )}
            {failed && <span role="alert">原图暂时无法读取，请重试。</span>}
            {image && (
                <SelectionEditor
                    action={image}
                    initial={value}
                    onClose={() => setImage(undefined)}
                    onConfirm={(selection) => {
                        onChange({ ...selection, width: image.width, height: image.height });
                        setImage(undefined);
                    }}
                />
            )}
        </>
    );
}
function SelectionEditor({ action, initial, onClose, onConfirm }: { action: SelectionImage; initial?: DraftSelection; onClose?: () => void; onConfirm: (value: CreativeSceneSelection) => void | Promise<void> }) {
    const imageRef = useRef<HTMLImageElement>(null);
    const startRef = useRef<SceneSelectionPoint | undefined>(undefined);
    const viewport = useRef<HTMLDivElement>(null);
    const [tool, setTool] = useState<keyof typeof tools>("box");
    const [zoom, setZoom] = useState(1);
    const [radius, setRadius] = useState(Math.max(1, Math.round(Math.min(action.width, action.height) / 80)));
    const [surface, setSurface] = useState<"colorOnly" | "textureOnly" | undefined>(initial?.brush?.textureOnly ? "textureOnly" : initial?.brush?.colorOnly ? "colorOnly" : undefined);
    const [strokes, setStrokes] = useState<SceneStroke[]>(initial?.brush?.strokes ?? []);
    const [redo, setRedo] = useState<SceneStroke[]>([]);
    const [draft, setDraft] = useState<SceneStroke>();
    const [original, setOriginal] = useState(false);
    const [cursor, setCursor] = useState<SceneSelectionPoint>();
    const confirmingRef = useRef(false);
    const [open, setOpen] = useState(!!onClose);
    const [loaded, setLoaded] = useState(false);
    const [region, setRegion] = useState<CreativeSceneSelection["region"] | undefined>(initial?.region);
    const [confirming, setConfirming] = useState(false);
    const [error, setError] = useState("");
    const point = (event: PointerEvent<HTMLDivElement>) => (imageRef.current && loaded ? sceneSelectionPoint({ x: event.clientX, y: event.clientY }, imageRef.current.getBoundingClientRect(), action) : undefined);
    const brush = useMemo(() => (strokes.length || draft ? { version: 1 as const, strokes: draft ? [...strokes, draft] : strokes } : undefined), [strokes, draft]);
    const invalidBrush = brush && !validSceneBrush(brush, action);
    const alpha = useMemo(() => (region && brush && !invalidBrush ? sceneBrushAlpha(region, brush) : undefined), [region, brush, invalidBrush]);
    const empty = alpha && !alpha.includes(0);
    const reset = () => {
        setRegion(undefined);
        setStrokes([]);
        setSurface(undefined);
        setRedo([]);
        setDraft(undefined);
        setOriginal(false);
        setTool("box");
        setCursor(undefined);
    };
    const move = (event: PointerEvent<HTMLDivElement>, finish = false) => {
        const end = point(event);
        const start = startRef.current;
        if (confirmingRef.current || !end || !event.isPrimary) return;
        if (tool === "protect" || tool === "restore") setCursor(end);
        if (!start) return;
        if (tool === "pan") {
            viewport.current?.scrollBy(start.x - event.clientX, start.y - event.clientY);
            startRef.current = { x: event.clientX, y: event.clientY };
        } else if (tool === "box") setRegion(sceneSelectionRegion(start, end));
        else if (draft) {
            const last = draft.points[draft.points.length - 1];
            const next: SceneStroke = last[0] === end.x && last[1] === end.y ? draft : { ...draft, points: [...draft.points, [end.x, end.y]] };
            if (finish) {
                setStrokes([...strokes, next]);
                setRedo([]);
                setDraft(undefined);
            } else setDraft(next);
        }
    };
    const show = () => {
        setOpen(true);
        setLoaded(false);
        setError("");
    };
    const close = () => {
        if (confirmingRef.current) return;
        startRef.current = undefined;
        setDraft(undefined);
        setCursor(undefined);
        setOpen(false);
        onClose?.();
    };
    const wholeImage = region?.width === action.width && region.height === action.height;
    const confirm = async () => {
        if (!region || wholeImage || invalidBrush || empty || draft || confirmingRef.current) return;
        confirmingRef.current = true;
        setConfirming(true);
        setError("");
        try {
            await onConfirm({
                baselineAssetId: action.baselineAssetId,
                region,
                ...(brush ? { brush: surface === "textureOnly" ? { ...brush, textureOnly: "weave-v3" as const } : surface === "colorOnly" ? { ...brush, colorOnly: true as const } : brush } : {}),
            });
            setOpen(false);
            reset();
        } catch {
            setError("修改位置未能确认，请刷新后重试。");
        } finally {
            confirmingRef.current = false;
            setConfirming(false);
        }
    };
    const overlay =
        region && !original ? (
            <div
                data-testid="creative-scene-selection-region"
                aria-hidden
                className="pointer-events-none absolute outline outline-edit-mask"
                style={{ left: `${(region.x / action.width) * 100}%`, top: `${(region.y / action.height) * 100}%`, width: `${(region.width / action.width) * 100}%`, height: `${(region.height / action.height) * 100}%` }}
            >
                {alpha ? <MaskPreview alpha={alpha} width={region.width} height={region.height} /> : <div className="h-full w-full bg-edit-mask/50" />}
            </div>
        ) : null;
    return (
        <>
            {!onClose && (
                <div data-testid="creative-scene-selection-preview" className="mt-3 w-full min-w-0 space-y-3">
                    <button
                        type="button"
                        aria-label="放大图片并选择修改位置"
                        disabled={confirming}
                        onClick={show}
                        className="relative block max-w-full cursor-zoom-in overflow-hidden rounded-md ring-1 ring-border hover:ring-primary focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-wait disabled:opacity-60"
                        style={{ width: Math.min(action.width, 520) }}
                    >
                        <img src={imagePreviewUrl(action.url, 960)} alt="待修改的原图" width={action.width} height={action.height} className="block h-auto w-full" onError={() => setError("原图暂时无法读取，请刷新后重试。")} />
                        {overlay}
                    </button>
                    <Button disabled={confirming} onClick={show}>
                        选择修改位置
                    </Button>
                    {!open && error ? (
                        <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                            {error}
                        </p>
                    ) : null}
                </div>
            )}
            <Modal
                title="选择修改位置"
                open={open}
                footer={null}
                centered
                width="fit-content"
                destroyOnHidden
                style={{ maxWidth: "calc(100vw - 32px)" }}
                mask={{ closable: false }}
                closable={{ "aria-label": "关闭大图", disabled: confirming }}
                keyboard={!confirming}
                onCancel={close}
            >
                <div data-testid="creative-scene-selection" className="space-y-3">
                    <p className="text-sm leading-6">改色时框住目标表面，尽量避开接头，不要切断杆件。新增物体时请包含接触阴影。选区外保持原样。</p>
                    <fieldset disabled={confirming} className="flex flex-wrap items-center gap-2">
                        {Object.entries(tools).map(([key, label]) => (
                            <Button
                                key={key}
                                aria-label={label}
                                aria-pressed={tool === key}
                                disabled={confirming || (!region && (key === "protect" || key === "restore"))}
                                type={tool === key ? "primary" : "default"}
                                onClick={() => {
                                    if (key === "box" || key === "protect" || key === "restore" || key === "pan") setTool(key);
                                    setOriginal(false);
                                }}
                            >
                                {label}
                            </Button>
                        ))}
                        <label className="flex items-center gap-1">
                            半径 <input aria-label="画笔半径" type="range" min={1} max={Math.max(1, Math.ceil(Math.min(action.width, action.height) / 8))} value={radius} onChange={(e) => setRadius(e.target.valueAsNumber)} />
                            {radius}px
                        </label>
                        <Button
                            aria-label="撤销"
                            disabled={!strokes.length || confirming}
                            onClick={() => {
                                setRedo([strokes[strokes.length - 1], ...redo]);
                                setStrokes(strokes.slice(0, -1));
                            }}
                        >
                            撤销
                        </Button>
                        <Button
                            aria-label="重做"
                            disabled={!redo.length || confirming}
                            onClick={() => {
                                setStrokes([...strokes, redo[0]]);
                                setRedo(redo.slice(1));
                            }}
                        >
                            重做
                        </Button>
                        <Button
                            onClick={() => {
                                reset();
                                setZoom(1);
                            }}
                        >
                            重置
                        </Button>
                        <Button aria-label="缩小" disabled={zoom === 1} onClick={() => setZoom(zoom - 1)}>
                            −
                        </Button>
                        {zoom}×
                        <Button aria-label="放大" disabled={zoom === 8} onClick={() => setZoom(zoom + 1)}>
                            ＋
                        </Button>
                        <Button aria-pressed={original} onClick={() => setOriginal(!original)}>
                            {original ? "显示选区" : "查看原图"}
                        </Button>
                    </fieldset>
                    <p className="text-xs text-muted-foreground">蓝色覆盖区允许修改。保护画笔擦除选区，恢复画笔只在框内生效。重新框选将清除笔迹。</p>
                    <div ref={viewport} className="mx-auto max-w-full overflow-auto rounded-md" style={{ width: `min(${action.width}px, calc(100vw - 80px), calc((100dvh - 350px) * ${action.width / action.height}))`, maxHeight: "calc(100dvh - 350px)" }}>
                        <div
                            className="relative"
                            style={{ width: `${zoom * 100}%`, touchAction: "none", cursor: tool === "pan" ? "grab" : "crosshair" }}
                            onPointerDown={(event) => {
                                if (confirmingRef.current || !event.isPrimary || event.button !== 0 || (original && tool !== "pan")) return;
                                const start = point(event);
                                if (!start) return;
                                event.preventDefault();
                                event.currentTarget.setPointerCapture(event.pointerId);
                                startRef.current = tool === "pan" ? { x: event.clientX, y: event.clientY } : start;
                                if (tool === "box") reset();
                                else if (tool !== "pan") setDraft({ mode: tool, radius, points: [[start.x, start.y]] });
                            }}
                            onPointerMove={(event) => move(event)}
                            onPointerLeave={() => setCursor(undefined)}
                            onPointerUp={(event) => {
                                if (event.isPrimary) {
                                    move(event, true);
                                    startRef.current = undefined;
                                }
                            }}
                            onPointerCancel={() => {
                                startRef.current = undefined;
                                setDraft(undefined);
                            }}
                        >
                            <img
                                ref={imageRef}
                                src={originalImageDownloadUrl(action.url)}
                                alt="选择修改位置的原图"
                                width={action.width}
                                height={action.height}
                                className="block h-auto w-full select-none"
                                draggable={false}
                                onLoad={() => setLoaded(true)}
                                onError={() => {
                                    setLoaded(false);
                                    setError("原图暂时无法读取，请刷新后重试。");
                                }}
                            />
                            {overlay}
                            {!original && cursor && (tool === "protect" || tool === "restore") ? (
                                <div
                                    aria-hidden
                                    className="pointer-events-none absolute rounded-full border border-white ring-1 ring-black"
                                    style={{ left: `${(100 * (cursor.x - radius)) / action.width}%`, top: `${(100 * (cursor.y - radius)) / action.height}%`, width: `${(200 * radius) / action.width}%`, height: `${(200 * radius) / action.height}%` }}
                                />
                            ) : null}
                        </div>
                    </div>
                    {empty || invalidBrush ? <p role="alert">{empty ? "请保留可编辑的区域。" : "笔迹过于复杂，请撤销后重新修边。"}</p> : null}
                    {wholeImage ? <p className="text-sm text-amber-700 dark:text-amber-300">请只选择需要修改的局部位置。</p> : null}
                    {error ? (
                        <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                        <Button type="primary" loading={confirming} disabled={!loaded || !region || wholeImage || invalidBrush || empty || !!draft || confirming} onClick={() => void confirm()}>
                            {onClose ? "保存选区" : "确认修改位置"}
                        </Button>
                        <Button
                            disabled={confirming}
                            onClick={() => {
                                reset();
                                close();
                            }}
                        >
                            取消选择
                        </Button>
                        <label className="flex items-center gap-2">
                            <input type="checkbox" checked={!!brush && surface === "colorOnly"} disabled={!brush || confirming} onChange={(event) => setSurface(event.target.checked ? "colorOnly" : undefined)} />
                            单色改色，保留原纹理
                        </label>
                        <label className="flex items-center gap-2">
                            <input type="checkbox" checked={!!brush && surface === "textureOnly"} disabled={!brush || confirming} onChange={(event) => setSurface(event.target.checked ? "textureOnly" : undefined)} />
                            细纹换材质，过滤异色（仅限单一表面）
                        </label>
                    </div>
                </div>
            </Modal>
        </>
    );
}
