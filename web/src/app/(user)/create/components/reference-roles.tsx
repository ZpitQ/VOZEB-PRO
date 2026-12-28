import { Button, Image, Modal, Select } from "antd";
import { useState } from "react";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { imagePreviewUrl } from "@/lib/media-image-url";
import { referenceDraft, referenceRoles } from "../creation-tools";

export function ReferenceRoles({ title, images, close, fill }: { title: keyof typeof referenceRoles; images: CreativeAsset[]; close: () => void; fill: (draft: string, roles: string[]) => void }) {
    const [roles, setRoles] = useState<string[]>(() => images.map(() => ""));
    const transfer = title === "商品融入场景";
    const choices = ["商品", ...(transfer ? ["场景"] : []), "构图", "风格", "光线", "商品身份"];
    const valid = roles.every(Boolean) && roles.filter((r) => r === "商品").length === 1 && (!transfer || roles.filter((r) => r === "场景").length === 1);
    const draft = valid ? referenceDraft(roles) : "";
    return (
        <Modal open title={title} onCancel={close} okText="填入草稿" okButtonProps={{ disabled: !valid }} onOk={() => fill(draft, roles)}>
            <p className="mb-3">请选择一张商品图{transfer ? "和一张场景图" : ""}，逐张核对用途。其他角度的同款商品请选择「商品身份」。</p>
            <div className="grid max-h-[46vh] gap-3 overflow-auto">
                {images.map((asset, i) => (
                    <div key={asset.id} className="flex items-center gap-3">
                        <Image width={54} height={54} className="rounded-lg object-cover" alt={asset.title} src={imagePreviewUrl(asset.serverUrl || asset.remoteUrl || "", 320)} />
                        <span className="flex-1">@图片{i + 1}</span>
                        <Select
                            className="w-40"
                            aria-label={`图片${i + 1}用途`}
                            placeholder="请选择用途"
                            value={roles[i] || undefined}
                            options={choices.map((value) => ({ value, label: value }))}
                            onChange={(value) => setRoles(roles.map((role, j) => (j === i ? value : role)))}
                        />
                    </div>
                ))}
            </div>
            {valid ? (
                <p className="mt-4">{draft}</p>
            ) : (
                <Button type="link" disabled={!roles.includes("商品") || (transfer && !roles.includes("场景"))} onClick={() => setRoles(roles.map((role) => role || (transfer ? "光线" : referenceRoles[title])))}>
                    其余图片仅参考{transfer ? "光线" : referenceRoles[title]}
                </Button>
            )}
        </Modal>
    );
}
