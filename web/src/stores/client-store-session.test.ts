import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Asset } from "@/lib/library-asset-contract";

const mocks = vi.hoisted(() => ({
    listAssets: vi.fn(),
    createAsset: vi.fn(),
    saveAsset: vi.fn(),
    deleteAsset: vi.fn(),
    uploadImage: vi.fn(),
    uploadMediaFile: vi.fn(),
}));

vi.mock("@/services/api/library-assets", () => ({
    listLibraryAssets: mocks.listAssets,
    createLibraryAsset: mocks.createAsset,
    saveLibraryAsset: mocks.saveAsset,
    deleteLibraryAsset: mocks.deleteAsset,
}));
vi.mock("@/services/image-storage", () => ({ uploadImage: mocks.uploadImage }));
vi.mock("@/services/file-storage", () => ({ uploadMediaFile: mocks.uploadMediaFile }));
import { useAssetStore } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";

describe("client store session isolation", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        useUserStore.getState().setUser(null);
        useAssetStore.getState().reset();
    });

    it("reloads assets after a reset instead of reusing the previous user's request", async () => {
        const oldRequest = deferred<Asset[]>();
        const freshAssets = [textAsset("asset-b", "用户 B 素材")];
        mocks.listAssets.mockReturnValueOnce(oldRequest.promise).mockResolvedValueOnce(freshAssets);

        useUserStore.getState().setUser(user("user-a"));
        const oldHydrate = useAssetStore.getState().hydrate();
        useAssetStore.getState().reset();
        useUserStore.getState().setUser(user("user-b"));
        const freshHydrate = useAssetStore.getState().hydrate();

        oldRequest.resolve([textAsset("asset-a", "用户 A 素材")]);
        await Promise.all([oldHydrate, freshHydrate]);

        expect(mocks.listAssets).toHaveBeenCalledTimes(2);
        expect(useAssetStore.getState().assets).toEqual(freshAssets);
    });

    it("refreshes hydrated assets when a picker requests the latest server state", async () => {
        const initialAssets = [textAsset("asset-old", "旧素材")];
        const freshAssets = [textAsset("asset-new", "新素材")];
        mocks.listAssets.mockResolvedValueOnce(initialAssets).mockResolvedValueOnce(freshAssets);
        useUserStore.getState().setUser(user("user-a"));

        await useAssetStore.getState().hydrate();
        await useAssetStore.getState().hydrate(true);

        expect(mocks.listAssets).toHaveBeenCalledTimes(2);
        expect(useAssetStore.getState().assets).toEqual(freshAssets);
    });
});

function deferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((promiseResolve) => {
        resolve = promiseResolve;
    });
    return { promise, resolve };
}

function user(id: string) {
    return {
        id,
        accountId: id === "user-a" ? "0001" : "0002",
        username: id,
        email: `${id}@example.test`,
        displayName: id,
        bio: "",
        role: "user" as const,
        adminPermissions: [],
        status: "active" as const,
        planId: "free",
        planName: "免费",
        hasActivePlan: false,
        pointsBalance: 0,
        mfaEnabled: false,
    };
}

function textAsset(id: string, title: string): Asset {
    const now = new Date().toISOString();
    return { id, kind: "text", title, coverUrl: "", tags: [], data: { content: title }, createdAt: now, updatedAt: now };
}
