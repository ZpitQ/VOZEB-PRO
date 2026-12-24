import { describe, expect, it } from "vitest";

import { cleanUserMediaReferences } from "./user-media-reference-cleanup";

const storageKey = "permanent/2026/08/21/images/a b.png";
const mediaUrl = "/api/reference-assets/permanent/2026/08/21/images/a%20b.png";

describe("user media reference cleanup", () => {
    it("removes media descriptors while preserving unrelated values", () => {
        const result = cleanUserMediaReferences(
            {
                coverUrl: mediaUrl,
                candidates: [
                    { id: "deleted", dataUrl: mediaUrl, storageKey },
                    { id: "kept", dataUrl: "/api/reference-assets/permanent/kept.png", storageKey: "permanent/kept.png" },
                ],
                title: "保留标题",
            },
            [storageKey],
        );

        expect(result.changed).toBe(true);
        expect(result.value).toEqual({ candidates: [{ id: "kept", dataUrl: "/api/reference-assets/permanent/kept.png", storageKey: "permanent/kept.png" }], title: "保留标题" });
    });
});
