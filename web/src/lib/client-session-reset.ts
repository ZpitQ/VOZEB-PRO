"use client";

import { resetPublicSession } from "@/stores/use-public-session-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { useUserStore } from "@/stores/use-user-store";

export async function resetClientSessionState() {
    useUserStore.getState().clearSession();
    resetPublicSession();
    useAssetStore.getState().reset();
    const { useCreateDraftAttachmentsStore } = await import("@/app/(user)/create/use-create-draft-attachments-store");
    useCreateDraftAttachmentsStore.getState().clear();
}
