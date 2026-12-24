export const CREATE_OVERVIEW_RECENT_ASSET_LIMIT = 8;

export type CreateOverviewMedia = {
    kind: "image" | "video";
    url: string;
};

export type CreateOverviewTask = {
    id: string;
    kind: "agent" | "image" | "video";
    source: string;
    title: string;
    createdAt: string;
    conversationId?: string;
    status?: "planning" | "running" | "paused";
};

export type CreateOverviewAsset = CreateOverviewMedia & {
    id: string;
    title: string;
    createdAt: string;
};

export type CreateWorkbenchOverviewPayload = {
    runningTasks: CreateOverviewTask[];
    recentAssets: CreateOverviewAsset[];
};
