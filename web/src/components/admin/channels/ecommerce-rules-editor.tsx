import { Button, Input } from "antd";
import { useState } from "react";
import { defaultEcommerceRules, type EcommerceRules } from "@/lib/ecommerce-rules";

const fields = [
    ["photography", "商业摄影要求", "商品展示和机位调整"],
    ["scene", "场景创作要求", "仅新建或整体更换场景"],
    ["optimization", "优化补充要求", "仅用户主动优化提示词"],
] as const;

export function EcommerceRulesEditor({ rules, saving, save }: { rules: EcommerceRules; saving: boolean; save: (rules: EcommerceRules) => Promise<boolean> }) {
    const [draft, setDraft] = useState<Partial<EcommerceRules>>({});
    const values = { ...rules, ...draft };
    const dirty = fields.some(([key]) => values[key] !== rules[key]);
    const blank = fields.some(([key]) => !values[key].trim());
    const [failed, setFailed] = useState(false);
    async function persist() {
        setFailed(false);
        if (!(await save(values))) {
            setFailed(true);
            return;
        }
        setDraft((current) => (current === draft ? {} : current));
    }
    return (
        <section className="mt-5 space-y-3 border-t border-current/10 pt-4" aria-label="电商创作规则">
            <h3 className="font-semibold">电商创作规则</h3>
            <p className="text-sm opacity-75">商品保护：保留商品身份、绑定用途和选区边界。智能优化：按意图整理原文，保留明确限制。以下要求只补充未指定的内容。</p>
            {fields.map(([key, label, hint]) => {
                const update = (value: string) => setDraft((current) => ({ ...current, [key]: value }));
                return (
                    <div key={key}>
                        <div className="mb-1 flex items-center gap-2">
                            <label htmlFor={`rule-${key}`}>{label}</label>
                            <span className="text-xs opacity-70">{hint}</span>
                            <Button className="ml-auto" type="link" size="small" aria-label={`恢复默认${label}`} onClick={() => update(defaultEcommerceRules[key])}>
                                恢复默认
                            </Button>
                        </div>
                        <Input.TextArea id={`rule-${key}`} autoSize={{ minRows: 2, maxRows: 6 }} value={values[key]} onChange={(event) => update(event.target.value)} />
                        {!values[key].trim() && <p role="alert">请填写内容或恢复默认</p>}
                    </div>
                );
            })}
            <div className="flex items-center gap-3">
                <Button type="primary" loading={saving} disabled={!dirty || blank} onClick={persist}>
                    保存创作规则
                </Button>
                <span role="status">{failed ? "保存失败，修改未生效" : dirty ? "规则修改尚未保存" : "仅对新任务生效"}</span>
            </div>
        </section>
    );
}
