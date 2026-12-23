"use client";
import { App, Button, Input, Modal, Popconfirm, Select } from "antd";
import { useState } from "react";
import { createMyPrompt, deleteMyPrompt, listMyPrompts, updateMyPrompt } from "@/services/api/my-prompts";

const category = "电商风格预设";
const fields = [
    { label: "色调", choices: ["美式中性日光", "柔和暖光", "自然中性光"], override: /暖|冷光|中性光|日光|色温|光照|光线|色调|白平衡/ },
    { label: "环境材质", choices: ["自然木质", "哑光质感", "轻盈织物"], override: /材质|木质|织物|金属|石材/ },
    { label: "构图", choices: ["主体居中", "留白构图", "三分构图"], override: /视角|角度|机位|构图|居中|留白|透视|侧面|°/ },
    { label: "陈列密度", choices: ["少量点缀", "适度陈列", "丰富陈列"], override: /陈列|摆件|摆放|清空|留空|软装|不增加/ },
];
type Choice = { id?: string; title: string; values: string[] };
export type StyleSelection = Choice & { owner: string; conversation?: string | null };
const example: Choice = { title: "美式中性日光", values: fields.map((field) => field.choices[0]) };
function preview(prompt: string, values: string[]) {
    if (/局部|只改|仅改|只把|仅把|只调|仅调|改色|换色|改为.*色|改成.*色|不变|保持原/.test(prompt)) return "";
    return fields.flatMap((field, i) => (field.override.test(prompt) ? [] : [`${field.label}偏好为${values[i]}`])).join("，");
}
export function styledRequest(prompt: string, values?: string[]) {
    const description = values && preview(prompt, values);
    return description ? `${prompt}\n本轮可选环境风格（仅用于未指定且允许变化的部分，商品和明确要求优先）${description}。` : prompt;
}
function savedChoice(item: { id: string; title: string; prompt: string }): Choice[] {
    const values = item.prompt.split("、");
    return values.length === fields.length && fields.every((field, i) => field.choices.includes(values[i])) ? [{ id: item.id, title: item.title, values }] : [];
}
export function EcommerceStylePicker({ prompt, selected, onChange }: { prompt: string; selected?: Choice; onChange: (item?: Choice) => void }) {
    const { message } = App.useApp();
    const [open, setOpen] = useState(false);
    const [working, setWorking] = useState(false);
    const [items, setItems] = useState<Choice[]>([]);
    const [draft, setDraft] = useState<Choice>(example);
    const description = preview(prompt, draft.values);
    async function run(action: () => Promise<void>) {
        setWorking(true);
        try {
            await action();
        } catch (error) {
            message.error(error instanceof Error ? error.message : "风格操作失败");
        } finally {
            setWorking(false);
        }
    }
    async function load() {
        const choices: Choice[] = [];
        for (let page = 1; ; page++) {
            const result = await listMyPrompts({ page, pageSize: 100, category, includeFacets: false });
            choices.push(...result.items.flatMap(savedChoice));
            if (!result.items.length || page * 100 >= result.total) break;
        }
        setItems(choices);
        setDraft(choices.find((item) => item.id === selected?.id) || (selected?.id ? example : selected) || example);
        setOpen(true);
    }
    async function save() {
        const data = { title: draft.title.trim(), prompt: draft.values.join("、"), category };
        const saved = draft.id ? await updateMyPrompt(draft.id, data) : await createMyPrompt(data);
        const next = { ...draft, id: saved.id, title: saved.title };
        setItems([next, ...items.filter((item) => item.id !== saved.id)]);
        setDraft(next);
    }
    async function remove(id: string) {
        await deleteMyPrompt(id);
        setItems(items.filter((item) => item.id !== id));
        if (selected?.id === id) onChange();
        setDraft(example);
    }
    return (
        <>
            <Button aria-label="电商风格预设" className="max-w-44 truncate" loading={!open && working} onClick={() => void run(load)}>
                {selected ? (preview(prompt, selected.values) ? `风格 · ${selected.title}` : "风格已暂停") : "风格预设"}
            </Button>
            <Modal title="本轮环境风格" open={open} onCancel={() => setOpen(false)} footer={null}>
                <div className="grid gap-4 py-2">
                    <Select
                        aria-label="选择风格预设"
                        value={draft.id || "example"}
                        options={[{ value: "example", label: "示例 · 美式中性日光" }, ...items.map((item) => ({ value: item.id, label: item.title }))]}
                        onChange={(id) => setDraft(items.find((item) => item.id === id) || example)}
                    />
                    <div className="grid grid-cols-2 gap-3">
                        {fields.map((field, index) => (
                            <label key={field.label} className="grid gap-1 text-xs">
                                {field.label}
                                <Select
                                    aria-label={field.label}
                                    value={draft.values[index]}
                                    options={field.choices.map((value) => ({ value, label: value }))}
                                    onChange={(value) => setDraft({ ...draft, values: draft.values.map((v, i) => (i === index ? value : v)) })}
                                />
                            </label>
                        ))}
                    </div>
                    <div className="rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-800">{description || "本轮优先保留原场景或仅做局部修改，不应用全局风格。"}</div>
                    <div className="flex gap-2">
                        <Input aria-label="预设名称" maxLength={32} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
                        <Button loading={working} disabled={!draft.title.trim()} onClick={() => void run(save)}>
                            {draft.id ? "保存修改" : "保存预设"}
                        </Button>
                    </div>
                    <div className="flex justify-end gap-2">
                        {draft.id && (
                            <Popconfirm title="删除这个个人预设？" okText="确认删除" onConfirm={() => draft.id && run(() => remove(draft.id!))}>
                                <Button danger disabled={working}>
                                    删除预设
                                </Button>
                            </Popconfirm>
                        )}
                        <Button
                            disabled={working}
                            onClick={() => {
                                onChange();
                                setOpen(false);
                            }}
                        >
                            不使用风格
                        </Button>
                        <Button
                            type="primary"
                            disabled={working || !description}
                            onClick={() => {
                                onChange({ ...draft, title: draft.title.trim() || "自定义" });
                                setOpen(false);
                            }}
                        >
                            应用到本轮
                        </Button>
                    </div>
                </div>
            </Modal>
        </>
    );
}
