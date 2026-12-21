import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { StoredGenerationLog } from "./generation-log-types";
import { readJsonDataFile, writeJsonDataFile } from "./data-adapter";
import { getGenerationLogEvaluation, listGenerationLogEvaluations } from "./generation-log-evaluation-store";
import { evaluateGenerationLog, parseGenerationLogEvaluationInput } from "./generation-log-evaluation-service";

const auth = vi.hoisted(() => ({ settings: vi.fn(), refund: vi.fn() }));
vi.mock("@/lib/auth/store", () => ({ getAuthSettings: auth.settings, refundUserPoints: auth.refund }));

let folder = "";
let server: Server;
let origin = "";
let requests: Array<{ body: unknown; cookie?: string; model?: string }>;
let report: unknown;
const actor = { id: "admin", username: "reviewer", displayName: "复盘管理员" };
const action = { kind: "ai_review", requestId: "11111111-1111-4111-8111-111111111111" } as const;
beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "generation-log-review-"));
    vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
    vi.stubEnv("VOZEB_PRO_DATA_DIR", folder);
    auth.refund.mockReset().mockResolvedValue({});
    requests = [];
    report = { outcome: "insufficient_evidence", summary: "未取得用户原话和反馈，不能判断需求满足程度。", limitations: ["原话缺失"], issues: [] };
    server = createServer(async (req, res) => {
        if (req.url?.startsWith("/api/reference-assets/chair")) {
            const bytes = await sharp({ create: { width: 32, height: 32, channels: 3, background: "white" } })
                .png()
                .toBuffer();
            res.writeHead(200, { "content-type": "image/png" }).end(bytes);
            return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        requests.push({ body: JSON.parse(Buffer.concat(chunks).toString("utf8")), cookie: req.headers.cookie, model: req.headers["x-vozeb-pro-logical-model"] as string });
        res.writeHead(200, { "content-type": "application/json", "x-vozeb-pro-points-cost": "0", "x-vozeb-pro-points-record-id": "zero-charge" }).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(report) } }] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("fixture port unavailable");
    origin = `http://127.0.0.1:${address.port}`;
    auth.settings.mockReset().mockResolvedValue({
        defaultModels: { textModel: "review-text" },
        logicalModels: [],
        systemChannels: [{ id: "fixture", name: "Fixture", apiKey: "fixture", baseUrl: origin, apiFormat: "openai", models: ["review-text"], enabled: true, advancedConfig: { protocol: "newapi", textModel: "review-text" } }],
    });
    await writeJsonDataFile("generation-logs.json", {
        version: 1,
        logs: [
            {
                id: "log",
                userId: "owner",
                username: "owner",
                displayName: "Owner",
                kind: "image",
                source: "agent",
                status: "success",
                prompt: "compiled",
                model: "image",
                title: "Result",
                summary: "saved",
                durationMs: 1000,
                count: 1,
                successCount: 1,
                failCount: 0,
                assets: [],
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            },
        ],
    });
});
afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    await rm(folder, { recursive: true, force: true });
    vi.unstubAllEnvs();
});

describe("manual generation log review", () => {
    it.each(["通过", "缺陷", "不可判断", "错误引用"])("compares stored images exactly once and checks evidence for %s", async (verdict) => {
        const db = await readJsonDataFile<{ version: number; logs: StoredGenerationLog[] }>("generation-logs.json", { version: 1, logs: [] });
        const png = async (background: string) =>
            "data:image/png;base64," +
            (
                await sharp({ create: { width: 32, height: 32, channels: 3, background } })
                    .png()
                    .toBuffer()
            ).toString("base64");
        const original = await png("white");
        const delivered = await png("blue");
        db.logs[0].assets = [{ type: "image", url: delivered }];
        db.logs[0].requestSnapshot = {
            version: 1,
            userPrompt: "只改右侧椅子，露出商品右侧约10°，保持展开状态",
            parameters: {},
            references: [{ id: "chair", kind: "image", name: "chair", mimeType: "image/png", url: "/api/reference-assets/chair", purposes: ["edit_target"] }],
            slots: [],
        };
        await writeJsonDataFile("generation-logs.json", db);
        report = {
            checks: ["指令完成度", "画面合理性", "未授权变化", "视角方向", "商品状态", "修改越界"].map((category) => ({
                category,
                verdict: verdict === "错误引用" ? "通过" : verdict,
                location: "右侧",
                expected: "蓝色",
                observed: "蓝色椅子",
                evidenceIds: ["ref:1", verdict === "错误引用" ? "result:99" : "result:1"],
            })),
        };
        const input = { logId: "log", actor, action: parseGenerationLogEvaluationInput({ ...action, mode: "visual" }), origin, cookie: "session=admin" };
        const result = await evaluateGenerationLog(input);
        expect(await evaluateGenerationLog(input)).toEqual(result);
        expect(requests).toHaveLength(1);
        expect(JSON.stringify(requests[0].body)).toContain("视角方向");
        expect(JSON.stringify(requests[0].body)).toContain(original);
        expect(JSON.stringify(requests[0].body)).toContain(delivered);
        expect(JSON.stringify(result)).not.toContain("data:image");
        expect(result).toMatchObject(
            verdict === "错误引用"
                ? { status: "failed", review: { refunded: true } }
                : { status: "completed", review: { mode: "visual", report: { outcome: verdict === "通过" ? "no_issue_observed" : verdict === "缺陷" ? "issues_found" : "insufficient_evidence" } } },
        );
    });
    it("archives unavailable visual evidence without billing or claiming a pass", async () => {
        const result = await evaluateGenerationLog({ logId: "log", actor, action: parseGenerationLogEvaluationInput({ ...action, mode: "visual" }), origin, cookie: "session=admin" });
        expect(result).toMatchObject({ status: "failed", review: { mode: "visual", error: expect.stringContaining("交付图") } });
        expect(requests).toHaveLength(0);
    });
    it("archives an immutable review, charges the triggering admin, and reuses concurrent or repeated requests", async () => {
        const input = { logId: "log", actor, action, origin, cookie: "session=admin" };
        await Promise.all([evaluateGenerationLog(input), evaluateGenerationLog(input)]);
        const completed = await evaluateGenerationLog(input);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ cookie: "session=admin", model: "review-text" });
        expect(completed).toMatchObject({
            status: "completed",
            userId: "owner",
            actorId: "admin",
            review: { mode: "text_metadata", model: { upstreamModel: "review-text" }, pointsCost: 0, pointsRecordId: "zero-charge", report: { outcome: "insufficient_evidence" } },
        });
        expect(await getGenerationLogEvaluation(completed.id)).toEqual(completed);
        await expect(evaluateGenerationLog({ ...input, logId: "different" })).rejects.toMatchObject({ status: 409 });
    });
    it("preserves invalid output as a failed review and refunds a zero point usage to the same admin", async () => {
        report = { outcome: "issues_found", summary: "杜撰", limitations: [], issues: [{ category: "wrong", message: "test", evidenceIds: ["invented"], recommendation: "test" }] };
        const saved = await evaluateGenerationLog({ logId: "log", actor, action, origin, cookie: "session=admin" });
        expect(saved).toMatchObject({ status: "failed", review: { pointsCost: 0, pointsRecordId: "zero-charge", refunded: true } });
        expect(auth.refund).toHaveBeenCalledWith("admin", "review-text", 0, "text", 1, undefined, "zero-charge");
        expect(await listGenerationLogEvaluations("log")).toEqual([saved]);
        expect(requests).toHaveLength(1);
    });
    it("saves user words as attributed transcribed feedback without a model call", async () => {
        const input = parseGenerationLogEvaluationInput({ requestId: action.requestId, kind: "feedback", sentiment: "unsatisfied", message: "桌腿数量不对" });
        const saved = await evaluateGenerationLog({ logId: "log", actor, action: input, origin, cookie: "session=admin" });
        expect(saved).toMatchObject({ kind: "feedback", actorId: "admin", feedback: { message: "桌腿数量不对", sentiment: "unsatisfied", source: "admin_transcribed" } });
        expect(requests).toHaveLength(0);
    });
});
