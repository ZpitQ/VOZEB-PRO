"use client";
import { App, Button, Checkbox, Modal } from "antd";
import { nanoid } from "nanoid";
import { useCallback, useState, useEffect, useRef } from "react";
import { seriesPrompt, seriesViews } from "@/lib/ecommerce-tools";
import { seriesQuote, seriesStatus } from "@/services/api/creative";
import type { useCreateAgent } from "../use-create-agent";

type Quote = Awaited<ReturnType<typeof seriesQuote>>;
type Queue = { id: string; base: string; views: string[]; model: string; unit: number; index: number; submitted: boolean; size?: string; quality?: string };
export function EcommerceSeries({
    agent,
    conversation,
    owner,
    base,
    model,
    close,
    image,
}: {
    agent: ReturnType<typeof useCreateAgent>;
    conversation: string;
    owner: string;
    base?: string;
    model: string;
    close: () => void;
    image?: { size?: string; quality?: string };
}) {
    const { message } = App.useApp();
    const key = `ecommerce-series:${owner}:${conversation}`;
    const [queue, setQueue] = useState<Queue>();
    const [running, setRunning] = useState(false);
    const [views, setViews] = useState<string[]>([]);
    const [quote, setQuote] = useState<Quote>();
    const lock = useRef(false);
    const source = agent.assets.find((a) => a.id === (queue?.base || base));
    const total = Number(((quote?.unit || 0) * views.length).toFixed(2));
    useEffect(() => {
        const saved = sessionStorage.getItem(key);
        if (saved) setQueue(JSON.parse(saved));
    }, [key]);
    useEffect(() => {
        if (!base) return;
        let active = true;
        void seriesQuote(conversation, base, model).then(
            (value) => {
                if (active) setQuote(value);
            },
            (error) => {
                if (active) message.error(error.message);
            },
        );
        return () => {
            active = false;
        };
    }, [conversation, base, model, message]);
    const save = useCallback(
        (next?: Queue) => {
            if (next) sessionStorage.setItem(key, JSON.stringify(next));
            else sessionStorage.removeItem(key);
            setQueue(next);
        },
        [key],
    );
    function start() {
        if (!base || !quote || lock.current || sessionStorage.getItem(key)) return;
        save({ id: `series-${nanoid()}`, base, model: quote.model, unit: quote.unit, views, index: 0, submitted: false, size: image?.size, quality: image?.quality });
        setRunning(true);
        close();
        setViews([]);
        setQuote(undefined);
    }
    // Persist before sending. A lost response can only be reconciled by a read, never by a second POST.
    const { sending, conversationLoading, submit } = agent;
    useEffect(() => {
        if (!queue || !running || sending || conversationLoading || lock.current) return;
        let active = true;
        async function advance(q: Queue) {
            if (q.submitted) {
                const run = await seriesStatus(conversation, `${q.id}-${q.index}`);
                if (!active) return;
                if (!run || !["completed", "failed", "cancelled"].includes(run.status)) {
                    setRunning(false);
                    message.info("请在原任务核对提交状态或完成确认，再继续系列");
                    return;
                }
                if (run.status === "cancelled" || q.index + 1 === q.views.length) {
                    save();
                    setRunning(false);
                    message.info(run.status === "cancelled" ? "已取消后续系列图" : "系列已结束，请逐张查看结果");
                    return;
                }
                save({ ...q, index: q.index + 1, submitted: false });
                return;
            }
            const current = await seriesQuote(conversation, q.base, q.model);
            if (!active) return;
            if (current.unit !== q.unit || current.model !== q.model || current.balance < Number((q.unit * (q.views.length - q.index)).toFixed(2))) {
                setRunning(false);
                message.warning("余额不足或报价已变化，未提交剩余图片");
                return;
            }
            const view = q.views[q.index];
            const prompt = seriesPrompt(view);
            lock.current = true;
            try {
                save({ ...q, submitted: true });
                const accepted = await submit(prompt, {
                    clientRequestId: `${q.id}-${q.index}`,
                    publicPrompt: prompt.slice(1),
                    assetIds: [q.base],
                    skillIds: ["ecommerce-image"],
                    modelIds: [q.model],
                    preferences: { mode: "image", image: { count: 1, size: q.size, quality: q.quality } },
                });
                if (!accepted) setRunning(false);
            } finally {
                lock.current = false;
            }
        }
        void advance(queue).catch((error) => {
            setRunning(false);
            message.error(error.message);
        });
        return () => {
            active = false;
        };
    }, [conversation, conversationLoading, save, message, queue, running, sending, submit]);
    if (queue)
        return (
            <div className="flex flex-wrap items-center justify-center gap-2 py-2 text-xs" role="status">
                系列 {queue.index + 1}/{queue.views.length} · {queue.views[queue.index]} · {running ? "按顺序执行" : "已暂停，先核对原任务"}
                {!running && (
                    <Button size="small" disabled={sending} onClick={() => setRunning(true)}>
                        核对并继续
                    </Button>
                )}
                <Button
                    size="small"
                    onClick={() => {
                        save();
                        setRunning(false);
                        close();
                    }}
                >
                    取消未开始项
                </Button>
            </div>
        );
    return (
        <Modal
            title="生成系列图"
            open={!!base}
            onCancel={() => {
                close();
                setQuote(undefined);
                setViews([]);
            }}
            onOk={start}
            okText="确认生成"
            okButtonProps={{ disabled: !quote || sending || views.length < 2 || total > quote.balance }}
        >
            <div className="grid gap-3 py-3">
                <p>选择至少两张。每张独立引用同一基准，按顺序提交。离开后回到本页核对并继续。</p>
                <Checkbox.Group className="!grid gap-2" value={views} onChange={setViews} options={seriesViews} />
                {views.map((v) => (
                    <div key={v}>
                        {v} ← {source?.title} · {base?.slice(-6)}
                    </div>
                ))}
                {quote && (
                    <p>
                        {quote.model} · 预计 {quote.unit} × {views.length} = {total} 积分，余额 {quote.balance}。含分析、规划和生图，复用与重试按实际结算。{total > quote.balance ? "余额不足" : ""}
                    </p>
                )}
            </div>
        </Modal>
    );
}
