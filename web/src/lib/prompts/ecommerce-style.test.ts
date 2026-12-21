import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { createPrompt, updatePrompt, deletePrompt, listPrompts } from "./store";

it("keeps a saved ecommerce style private across list, rename and delete", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ecommerce-style-"));
    vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
    vi.stubEnv("VOZEB_PRO_DATA_DIR", dir);
    try {
        const category = "电商风格预设";
        const style = { title: "客厅", category, prompt: "美式中性日光、自然木质、主体居中、少量点缀" };
        const item = await createPrompt("user", style, "owner");
        const other = { scope: "user" as const, ownerUserId: "other" };
        expect((await listPrompts({ ...other, category })).items).toEqual([]);
        await expect(updatePrompt(item.id, { ...style, title: "other" }, other)).rejects.toThrow("提示词不存在");
        await expect(deletePrompt(item.id, other)).rejects.toThrow("提示词不存在");
        expect((await listPrompts({ scope: "user", ownerUserId: "owner", category })).items).toMatchObject([{ title: "客厅", prompt: style.prompt }]);
    } finally {
        vi.unstubAllEnvs();
        await rm(dir, { recursive: true, force: true });
    }
});
