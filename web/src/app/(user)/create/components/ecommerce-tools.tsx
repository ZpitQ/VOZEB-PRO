"use client";
import { App, Button, Input, Modal, Popconfirm, Select } from "antd";
import { useState } from "react";
import { cameras, displays, requiredImages, roomPrompt } from "@/lib/ecommerce-tools";
import { createMyPrompt, deleteMyPrompt, listMyPrompts, updateMyPrompt } from "@/services/api/my-prompts";
import { checkRoom } from "@/services/api/creative";
import type { useCreateAgent } from "../use-create-agent";
const actions = "电商常用指令",
    rooms = "电商房间基准";
type Entry = { id?: string; title: string; prompt: string };
export function EcommerceTools({ agent, prompt, base, close, fill }: { agent: ReturnType<typeof useCreateAgent>; prompt: string; base?: string; close: () => void; fill: (value: string, room?: string) => void }) {
    const { message } = App.useApp();
    const [category, setCategory] = useState("");
    const [items, setItems] = useState<Entry[]>([]);
    const [draft, setDraft] = useState<Entry>({ title: "", prompt: "" });
    const [busy, setBusy] = useState(false);
    const room = !!base || category === rooms;
    const [conversation, id, camera, display] = base ? [agent.conversationId || "", base, ...draft.prompt.split("|").slice(2)] : draft.prompt.split("|");
    const angle = cameras.includes(camera) ? camera : cameras[0],
        decor = displays.includes(display) ? display : displays[0];
    const other = room && conversation !== agent.conversationId;
    const dismiss = () => {
        setCategory("");
        setDraft({ title: "", prompt: "" });
        close();
    };
    async function run(fn: () => Promise<void>) {
        setBusy(true);
        try {
            await fn();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "操作失败");
        } finally {
            setBusy(false);
        }
    }
    async function open(kind: string) {
        const all: Entry[] = [];
        for (let page = 1; ; page++) {
            const result = await listMyPrompts({ category: kind, page, pageSize: 100, includeFacets: false });
            all.push(...result.items);
            if (!result.items.length || page * 100 >= result.total) break;
        }
        setItems(all);
        setDraft(kind === actions ? { title: "", prompt } : all[0] || { title: "", prompt: "" });
        setCategory(kind);
    }
    async function save() {
        if (room) await checkRoom(conversation, id);
        const data = { title: draft.title.trim(), category: room ? rooms : actions, prompt: room ? [conversation, id, angle, decor].join("|") : draft.prompt.trim() };
        const item = draft.id ? await updateMyPrompt(draft.id, data) : await createMyPrompt(data);
        message.success("已保存");
        if (base) return dismiss();
        setItems([item, ...items.filter((i) => i.id !== item.id)]);
        setDraft(item);
    }
    async function apply() {
        if (prompt.replace(/@图片\d+/gu, "").trim() && prompt.trim() !== draft.prompt.trim()) throw new Error("请先处理当前输入");
        if (!room) {
            const count = requiredImages(draft.prompt);
            if (count > agent.selectedAssets.length) throw new Error(`请先引用至少 ${count} 张图片`);
            fill(draft.prompt);
        } else {
            if (!conversation || !id) throw new Error("房间记录无效，请重新选择");
            await checkRoom(conversation, id);
            if (other) {
                if (agent.selectedAssets.length) throw new Error("请先处理当前引用，再打开原对话");
                await agent.openConversation(conversation);
                message.info("请上传一个新商品，再从常用与房间中套用");
            } else {
                const product = agent.selectedAssets[0];
                if (agent.selectedAssets.length !== 1 || product.id === id || (product.sourceRunId && product.sourceRunId !== "upload")) throw new Error("请只上传或引用一张新的商品图");
                if (!agent.assets.some((a) => a.id === id && a.status === "ready")) throw new Error("请重新打开原对话选择房间");
                agent.restoreAttachments([product.id, id]);
                fill(roomPrompt(angle, decor), id);
            }
        }
        dismiss();
    }
    return (
        <>
            {!base && (
                <Button disabled={agent.sending || busy} aria-busy={busy && !category} onClick={() => void run(() => open(actions))}>
                    常用与房间
                </Button>
            )}
            <Modal title={base ? "保存房间" : "常用与房间"} open={!!category || !!base} onCancel={dismiss} footer={null}>
                <div className="grid gap-3 py-3">
                    {!base && (
                        <>
                            <div className="flex gap-2">
                                {[actions, rooms].map((kind) => (
                                    <Button key={kind} disabled={busy} type={category === kind ? "primary" : "default"} onClick={() => void run(() => open(kind))}>
                                        {kind}
                                    </Button>
                                ))}
                            </div>
                            <Select
                                aria-label="选择个人记录"
                                placeholder="暂无房间，请从成图菜单保存"
                                value={draft.id || (!room ? "new" : undefined)}
                                options={[...(!room ? [{ label: "新建指令", value: "new" }] : []), ...items.map((i) => ({ label: i.title, value: i.id }))]}
                                onChange={(value) => setDraft(items.find((i) => i.id === value) || { title: "", prompt })}
                            />
                        </>
                    )}
                    {(!room || base || draft.id) && (
                        <>
                            <Input aria-label="记录名称" placeholder="名称" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                            {room ? (
                                <>
                                    <p>仅保存原图引用，不延长有效期。请在原对话选择一张新商品图。</p>
                                    <Select aria-label="房间机位" value={angle} options={cameras.map((value) => ({ value }))} onChange={(v) => setDraft({ ...draft, prompt: [conversation, id, v, decor].join("|") })} />
                                    <Select aria-label="房间陈列" value={decor} options={displays.map((value) => ({ value }))} onChange={(v) => setDraft({ ...draft, prompt: [conversation, id, angle, v].join("|") })} />
                                </>
                            ) : (
                                <>
                                    <Input.TextArea aria-label="修改指令" value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
                                    <p>用 @图片1、@图片2 指向本轮引用，填入后可继续修改。</p>
                                </>
                            )}
                            <div className="flex gap-2">
                                <Button disabled={busy || !draft.title.trim() || (!room && !draft.prompt.trim())} onClick={() => void run(save)}>
                                    {draft.id ? "保存修改" : "保存记录"}
                                </Button>
                                {draft.id && (
                                    <Popconfirm
                                        title="移除此记录？"
                                        onConfirm={() =>
                                            run(async () => {
                                                await deleteMyPrompt(draft.id!);
                                                dismiss();
                                            })
                                        }
                                    >
                                        <Button disabled={busy}>移除记录</Button>
                                    </Popconfirm>
                                )}
                                {!base && (
                                    <Button type="primary" disabled={busy || !draft.prompt.trim() || agent.sending} onClick={() => void run(apply)}>
                                        {room ? (other ? "打开原对话" : "套用房间") : "填入指令"}
                                    </Button>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </Modal>
        </>
    );
}
