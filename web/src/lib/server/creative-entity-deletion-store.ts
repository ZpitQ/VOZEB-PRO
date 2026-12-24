import { readJsonDataFile, withJsonDataFileLock, withJsonDataFileLocks, writeJsonDataFile } from "@/lib/server/data-adapter";
import { ensurePostgresSchema, getDatabaseProvider, withPostgresTransaction, type QueryExecutor } from "@/lib/server/database";
import type { RuntimeFileDatabase } from "@/lib/server/creative-runtime-repository";
import type { GenerationLogDatabase } from "@/lib/server/generation-log-types";
import type { GenerationLogEvaluationDatabase } from "@/lib/server/database/generation-log-evaluation-repository";
import type { StoredGenerationTaskRecord } from "@/lib/server/generation-task-store";
import { collectLocalMediaStorageKeys } from "@/lib/server/local-media-references";

const FILES = ["creative-runtime.json", "generation-logs.json", "generation-tasks.json", "local-media-assets.json"] as const;

type LocalMediaFile = { version: 1; assets: Array<{ ownerUserId: string; storageKey: string; conversationId?: string; taskId?: string }> };
export type CreativeEntityDeletionResult = {
    deletedConversations: number;
    mediaStorageKeys: string[];
};

export async function deleteCreativeConversationAggregates(userId: string, conversationIds: string[]): Promise<CreativeEntityDeletionResult> {
    const ids = normalizeIds(conversationIds);
    const ownerUserId = userId.trim();
    if (!ownerUserId || !ids.length) return emptyResult();
    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return withPostgresTransaction((client) => deletePostgresEntities(client, ownerUserId, ids));
    }
    return deleteFileEntities(ownerUserId, ids);
}

async function deletePostgresEntities(client: QueryExecutor, userId: string, ids: string[]): Promise<CreativeEntityDeletionResult> {
    const conversationResult = await client.query<{ id: string }>("SELECT id FROM creative_conversations WHERE user_id = $1 AND surface = 'chat' AND id = ANY($2::text[]) FOR UPDATE", [userId, ids]);
    const conversationIds = conversationResult.rows.map((row) => text(row.id)).filter(Boolean);
    if (!conversationIds.length) return emptyResult();

    const messageRunResult = await client.query<{ run_id: string }>(
        `SELECT DISTINCT run_id FROM creative_messages
         WHERE conversation_id = ANY($1::text[]) AND run_id IS NOT NULL`,
        [conversationIds],
    );
    const messageRunIds = messageRunResult.rows.map((row) => text(row.run_id)).filter(Boolean);
    const taskRows = await selectPostgresTasks(client, userId, conversationIds, messageRunIds);
    const taskIds = taskRows.map((row) => text(row.id)).filter(Boolean);
    const logResult = await client.query<Record<string, unknown>>(
        `SELECT id, request_snapshot FROM generation_logs
         WHERE user_id = $1
           AND (conversation_id = ANY($2::text[]) OR task_id = ANY($3::text[]))
         FOR UPDATE`,
        [userId, conversationIds, taskIds],
    );
    const logIds = logResult.rows.map((row) => text(row.id)).filter(Boolean);
    const assetResult = await client.query<Record<string, unknown>>(
        `SELECT storage_key, server_url, remote_url, metadata FROM creative_assets
         WHERE user_id = $1 AND conversation_id = ANY($2::text[])
         FOR UPDATE`,
        [userId, conversationIds],
    );
    const logAssetResult = await client.query<Record<string, unknown>>(
        `SELECT url, remote_url, server_url FROM generation_log_assets
         WHERE generation_log_id = ANY($1::text[])
         FOR UPDATE`,
        [logIds],
    );
    const mediaRegistrationResult = await client.query<Record<string, unknown>>(
        `SELECT storage_key FROM local_media_assets
         WHERE owner_user_id = $1
           AND (conversation_id = ANY($2::text[]) OR task_id = ANY($3::text[]))
         FOR UPDATE`,
        [userId, conversationIds, taskIds],
    );
    const mediaStorageKeys = collectDeletionMediaKeys([...taskRows, ...logResult.rows, ...assetResult.rows, ...logAssetResult.rows, ...mediaRegistrationResult.rows]);
    const runIds = normalizeIds([...messageRunIds, ...taskRows.flatMap((row) => [text(row.id), text(row.run_id)])]);

    if (runIds.length) await client.query("DELETE FROM creative_run_events WHERE run_id = ANY($1::text[])", [runIds]);
    if (logIds.length) await client.query("DELETE FROM generation_logs WHERE user_id = $1 AND id = ANY($2::text[])", [userId, logIds]);
    if (taskIds.length) await client.query("DELETE FROM generation_tasks WHERE user_id = $1 AND id = ANY($2::text[])", [userId, taskIds]);
    if (conversationIds.length) await client.query("DELETE FROM creative_conversations WHERE user_id = $1 AND id = ANY($2::text[])", [userId, conversationIds]);

    return { deletedConversations: conversationIds.length, mediaStorageKeys };
}

async function selectPostgresTasks(client: QueryExecutor, userId: string, conversationIds: string[], rootRunIds: string[]) {
    const rows: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    let parentIds: string[] = [];
    do {
        const result = parentIds.length
            ? await client.query<Record<string, unknown>>(
                  `SELECT id, run_id, parent_task_id, payload, result_payload FROM generation_tasks
                   WHERE user_id = $1 AND (parent_task_id = ANY($2::text[]) OR run_id = ANY($2::text[]))
                   FOR UPDATE`,
                  [userId, parentIds],
              )
            : await client.query<Record<string, unknown>>(
                  `SELECT id, run_id, parent_task_id, payload, result_payload FROM generation_tasks
                   WHERE user_id = $1
                     AND (conversation_id = ANY($2::text[]) OR id = ANY($3::text[]) OR run_id = ANY($3::text[]))
                   FOR UPDATE`,
                  [userId, conversationIds, rootRunIds],
              );
        parentIds = result.rows.map((row) => text(row.id)).filter((id) => id && !ids.has(id));
        for (const row of result.rows) {
            const id = text(row.id);
            if (!id || ids.has(id)) continue;
            ids.add(id);
            rows.push(row);
        }
    } while (parentIds.length);
    return rows;
}

async function deleteFileEntities(userId: string, ids: string[]): Promise<CreativeEntityDeletionResult> {
    // Acquire evaluations after the parent log; sorting both filenames would reverse that order.
    return withJsonDataFileLocks([...FILES], () =>
        withJsonDataFileLock("generation-log-evaluations.json", async () => {
            const before = await readDeletionFiles();
            const requestedConversationIds = new Set(ids);
            const conversations = before.runtime.conversations.filter((conversation) => conversation.userId === userId && conversation.surface === "chat" && requestedConversationIds.has(conversation.id));
            const conversationIds = new Set(conversations.map((conversation) => conversation.id));
            if (!conversationIds.size) return emptyResult();

            const messageRunIds = new Set(before.runtime.messages.filter((message) => conversationIds.has(message.conversationId) && message.runId).map((message) => message.runId!));
            const tasks = selectFileTasks(before.tasks, userId, conversationIds, messageRunIds);
            const taskIds = new Set(tasks.map((task) => task.id));
            const logs = before.logs.logs.filter((log) => log.userId === userId && ((Boolean(log.conversationId) && conversationIds.has(log.conversationId!)) || (Boolean(log.taskId) && taskIds.has(log.taskId!))));
            const logIds = new Set(logs.map((log) => log.id));
            const deletedAssets = before.runtime.assets.filter((asset) => asset.userId === userId && conversationIds.has(asset.conversationId));
            const runIds = new Set([...messageRunIds, ...tasks.flatMap((task) => [task.id, task.runId || ""]).filter(Boolean)]);
            const mediaRegistrations = before.media.assets.filter((asset) => asset.ownerUserId === userId && ((asset.conversationId && conversationIds.has(asset.conversationId)) || (asset.taskId && taskIds.has(asset.taskId))));
            const mediaStorageKeys = collectDeletionMediaKeys([...deletedAssets, ...logs, ...tasks, ...mediaRegistrations]);

            const next = {
                runtime: {
                    ...before.runtime,
                    conversations: before.runtime.conversations.filter((conversation) => !conversationIds.has(conversation.id)),
                    messages: before.runtime.messages.filter((message) => !conversationIds.has(message.conversationId)),
                    assets: before.runtime.assets.filter((asset) => !conversationIds.has(asset.conversationId)),
                    events: before.runtime.events.filter((event) => !runIds.has(event.runId)),
                },
                logs: { ...before.logs, logs: before.logs.logs.filter((log) => !logIds.has(log.id)) },
                evaluations: { ...before.evaluations, evaluations: before.evaluations.evaluations.filter((record) => !logIds.has(record.logId)) },
                tasks: before.tasks.filter((task) => !taskIds.has(task.id)),
                media: before.media,
            };
            try {
                await writeDeletionFiles(next);
            } catch (error) {
                await Promise.allSettled([
                    writeJsonDataFile("creative-runtime.json", before.runtime),
                    writeJsonDataFile("generation-tasks.json", before.tasks),
                    writeJsonDataFile("generation-logs.json", before.logs),
                    writeJsonDataFile("generation-log-evaluations.json", before.evaluations),
                ]);
                throw error;
            }
            return {
                deletedConversations: conversationIds.size,
                mediaStorageKeys,
            };
        }),
    );
}

function selectFileTasks(tasks: StoredGenerationTaskRecord[], userId: string, conversationIds: Set<string>, rootRunIds: Set<string>) {
    const selected = new Set(tasks.filter((task) => task.userId === userId && ((task.conversationId && conversationIds.has(task.conversationId)) || rootRunIds.has(task.id) || Boolean(task.runId && rootRunIds.has(task.runId)))).map((task) => task.id));
    let changed = true;
    while (changed) {
        changed = false;
        for (const task of tasks) {
            if (task.userId !== userId || selected.has(task.id) || (!task.parentTaskId && !task.runId)) continue;
            if ((task.parentTaskId && selected.has(task.parentTaskId)) || (task.runId && selected.has(task.runId))) {
                selected.add(task.id);
                changed = true;
            }
        }
    }
    return tasks.filter((task) => selected.has(task.id));
}

async function readDeletionFiles() {
    const [runtime, logs, evaluations, tasks, media] = await Promise.all([
        readJsonDataFile<RuntimeFileDatabase>("creative-runtime.json", { version: 1, nextEventId: 1, conversations: [], messages: [], assets: [], events: [] }),
        readJsonDataFile<GenerationLogDatabase>("generation-logs.json", { version: 1, logs: [] }),
        readJsonDataFile<GenerationLogEvaluationDatabase>("generation-log-evaluations.json", { version: 1, evaluations: [] }),
        readJsonDataFile<StoredGenerationTaskRecord[]>("generation-tasks.json", []),
        readJsonDataFile<LocalMediaFile>("local-media-assets.json", { version: 1, assets: [] }),
    ]);
    return { runtime, logs, evaluations, tasks, media };
}

async function writeDeletionFiles(value: Awaited<ReturnType<typeof readDeletionFiles>>) {
    await writeJsonDataFile("creative-runtime.json", value.runtime);
    await writeJsonDataFile("generation-tasks.json", value.tasks);
    await writeJsonDataFile("generation-log-evaluations.json", value.evaluations);
    await writeJsonDataFile("generation-logs.json", value.logs);
}

function collectDeletionMediaKeys(values: unknown[]) {
    return Array.from(new Set(values.flatMap(collectLocalMediaStorageKeys))).sort();
}

function normalizeIds(values: string[]) {
    return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim();
}

function emptyResult(): CreativeEntityDeletionResult {
    return { deletedConversations: 0, mediaStorageKeys: [] };
}
