import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    getPublicUsersByIds: vi.fn(),
    listExternalStorageFiles: vi.fn(),
    deleteExternalStorageFiles: vi.fn(),
    references: vi.fn(),
    audit: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/auth/store", () => ({ getPublicUsersByIds: mocks.getPublicUsersByIds, isAuthInputError: vi.fn(() => false) }));
vi.mock("@/lib/server/object-storage-service", () => ({
    getExternalStorageReferences: mocks.references,
    deleteExternalStorageFiles: mocks.deleteExternalStorageFiles,
    listExternalStorageFiles: mocks.listExternalStorageFiles,
}));
vi.mock("@/lib/server/audit-log-store", () => ({ auditActorFromRequest: vi.fn(() => ({ id: "admin" })), safeRecordAuditLog: mocks.audit }));

import { POST } from "./references/route";
import { DELETE, GET } from "./route";

describe("GET /api/admin/object-storage/files", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getCurrentUser.mockResolvedValue({ id: "admin", role: "admin", status: "active", adminPermissions: ["system.manage"] });
        mocks.listExternalStorageFiles.mockResolvedValue({ items: [{ key: "media/image.webp", ownerUserId: "user-one" }], bucket: "media", prefix: "vozeb-pro/" });
        mocks.getPublicUsersByIds.mockResolvedValue([{ id: "user-one", accountId: "0001", username: "creator", displayName: "创作者" }]);
        mocks.deleteExternalStorageFiles.mockResolvedValue({ deleted: 1, blocked: [] });
    });

    it("audits destructive object deletion", async () => {
        const response = await DELETE(
            new Request("http://localhost/api/admin/object-storage/files", {
                method: "DELETE",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ keys: ["media/image.webp"] }),
            }),
        );

        expect(response.status).toBe(200);
        expect(mocks.deleteExternalStorageFiles).toHaveBeenCalledWith(["media/image.webp"]);
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "admin.object-storage.files.delete", metadata: { requested: 1, deleted: 1, blocked: 0 } }));
    });

    it("requires an administrator", async () => {
        mocks.getCurrentUser.mockResolvedValueOnce({ id: "user-one", role: "user" });

        expect((await GET(new Request("http://localhost/api/admin/object-storage/files"))).status).toBe(403);
        expect(mocks.listExternalStorageFiles).not.toHaveBeenCalled();
    });

    it("adds public owner identity without replacing the internal relation key", async () => {
        const response = await GET(new Request("http://localhost/api/admin/object-storage/files?limit=30&ownerUserId=user-one"));
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(mocks.listExternalStorageFiles).toHaveBeenCalledWith(expect.objectContaining({ limit: 30, ownerUserId: "user-one" }));
        expect(mocks.getPublicUsersByIds).toHaveBeenCalledWith(["user-one"]);
        expect(payload.data.items[0]).toMatchObject({ ownerUserId: "user-one", ownerAccountId: "0001", ownerUsername: "creator", ownerDisplayName: "创作者" });
    });
});

describe("POST /api/admin/object-storage/files/references", () => {
    const query = (key: unknown) => POST(new Request("http://localhost/api/admin/object-storage/files/references", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) }));
    const admin = { id: "admin", role: "admin", status: "active", adminPermissions: ["system.manage"] };
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getCurrentUser.mockResolvedValue(admin);
    });
    it.each([
        [null, 401],
        [{ role: "user" }, 403],
    ])("requires storage permission for %j", async (user, status) => {
        mocks.getCurrentUser.mockResolvedValueOnce(user);
        expect((await query("media/one")).status).toBe(status);
        expect(mocks.references).not.toHaveBeenCalled();
    });
    it("rejects batches", async () => {
        expect((await query(["one", "two"])).status).toBe(400);
    });
    it("returns only the count and omits the key from audit", async () => {
        mocks.references.mockResolvedValue({ referenceCount: 3 });
        const response = await query("media/private");
        expect(await response.json()).toEqual({ code: 0, data: { referenceCount: 3 }, msg: "OK" });
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("media/private");
    });
    it("distinguishes missing registrations from unavailable counts", async () => {
        mocks.references.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private"));
        expect((await query("media/one")).status).toBe(404);
        const failed = await query("media/two");
        expect(failed.status).toBe(500);
        expect(await failed.json()).toMatchObject({ data: null, msg: "引用查询失败" });
    });
});
