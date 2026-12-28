"use client";

import { EcommerceRulesEditor } from "./channels/ecommerce-rules-editor";
import { Panel, PanelHeader } from "@/components/admin/admin-panel";
import { AdminChannelWorkspace } from "@/components/admin/channels/admin-channel-workspace";
import { Button } from "antd";
import { Save } from "lucide-react";

import type { AdminDashboardController } from "./use-admin-dashboard-controller";

export function AdminChannelsSection({ controller }: { controller: AdminDashboardController }) {
    const { settings, setSettings, settingsLoading, fetchingModelId, activeSection, saveSettings, deleteChannel, fetchModelsForChannel, fetchAllModels } = controller;
    if (activeSection !== "channels") return null;
    return (
        <Panel>
            <PanelHeader
                title="模型渠道"
                description="管理上游渠道、协议、模型能力与站内逻辑模型路由。"
                actions={
                    <Button
                        type="primary"
                        aria-label="保存模型渠道配置"
                        title="保存模型渠道配置"
                        loading={settingsLoading}
                        icon={<Save className="size-4" />}
                        onClick={() =>
                            saveSettings(
                                (current) => ({
                                    systemChannels: current.systemChannels,
                                    logicalModels: current.logicalModels,
                                    defaultModels: current.defaultModels,
                                    ecommerceGenerationEnabled: current.ecommerceGenerationEnabled,
                                    ecommerceVisualQualityCheckEnabled: current.ecommerceVisualQualityCheckEnabled,
                                    ecommerceModelRoles: current.ecommerceModelRoles,
                                }),
                                "模型渠道配置已保存",
                            )
                        }
                    >
                        保存更改
                    </Button>
                }
            />
            <div className="p-3 sm:p-5">
                <AdminChannelWorkspace
                    settings={{
                        systemChannels: settings.systemChannels,
                        logicalModels: settings.logicalModels,
                        defaultModels: settings.defaultModels,
                        ecommerceGenerationEnabled: settings.ecommerceGenerationEnabled,
                        ecommerceVisualQualityCheckEnabled: settings.ecommerceVisualQualityCheckEnabled,
                        ecommerceModelRoles: settings.ecommerceModelRoles,
                    }}
                    rulesEditor={<EcommerceRulesEditor rules={settings.ecommerceRules} saving={settingsLoading} save={(ecommerceRules) => saveSettings({ ecommerceRules }, "电商创作规则已保存")} />}
                    fetchingModelId={fetchingModelId}
                    saving={settingsLoading}
                    onChange={(next) => setSettings((current) => ({ ...current, ...next }))}
                    onDeleteChannel={deleteChannel}
                    onFetchModels={fetchModelsForChannel}
                    onFetchAll={fetchAllModels}
                    onPersist={(next, successText) => saveSettings(next, successText)}
                />
            </div>
        </Panel>
    );
}
