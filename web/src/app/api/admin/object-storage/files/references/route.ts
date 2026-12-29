import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { readJsonBodyResult } from "@/lib/auth/request";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { getExternalStorageReferences } from "@/lib/server/object-storage-service";
import { hasAdminPermission } from "@/lib/admin-permissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    if (!hasAdminPermission(user, "system.manage")) return NextResponse.json({ code: 403, data: null, msg: "当前管理员没有管理存储的职责权限" }, { status: 403 });
    const parsed = await readJsonBodyResult<{ key?: unknown }>(request);
    if (!parsed.ok) return NextResponse.json({ code: parsed.status, data: null, msg: parsed.message }, { status: parsed.status });
    const key = parsed.data?.key;
    if (typeof key !== "string" || !key.trim()) return NextResponse.json({ code: 400, data: null, msg: "请选择单个对象" }, { status: 400 });
    const audit = { action: "admin.object-storage.files.references", actor: auditActorFromRequest(request, user), target: { type: "object_storage", id: "primary" } };
    try {
        const data = await getExternalStorageReferences(key);
        await safeRecordAuditLog({ ...audit, status: data ? "success" : "failure" });
        if (!data) return NextResponse.json({ code: 404, data: null, msg: "文件信息已变化，请刷新" }, { status: 404 });
        return NextResponse.json({ code: 0, data, msg: "OK" }, { headers: { "Cache-Control": "private, no-store" } });
    } catch {
        await safeRecordAuditLog({ ...audit, status: "failure" });
        return NextResponse.json({ code: 500, data: null, msg: "引用查询失败" }, { status: 500 });
    }
}
