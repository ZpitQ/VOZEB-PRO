import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getFreshAuthSettings, setAuthSettings } from "./store-settings-actions";
import { AUTH_DATA_FILE } from "./store-foundation";
import { readAuthDb, writeAuthDb } from "./store-repository";

it("keeps original retired settings on disk without loading them into active settings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "retired-settings-"));
    try {
        vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
        vi.stubEnv("VOZEB_PRO_DATA_DIR", dir);
        const file = join(dir, AUTH_DATA_FILE);
        const archive = [{ id: "custom", enabled: true, instructions: "PRIVATE_ARCHIVED_TAG" }];
        expect(await getFreshAuthSettings()).not.toHaveProperty("agentSkills");
        await writeFile(file, JSON.stringify({ settings: { agentSkills: archive } }));
        await setAuthSettings({ freeDailyPoints: 37 });
        const db = await readAuthDb();
        expect(db.settings.freeDailyPoints).toBe(37);
        expect(db.settings).not.toHaveProperty("agentSkills");
        expect(JSON.parse(await readFile(file, "utf8")).settings.agentSkills).toEqual(archive);
        await writeAuthDb(db);
        expect(JSON.parse(await readFile(file, "utf8")).settings.agentSkills).toEqual(archive);
    } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
    }
});
