import { inlineImageData } from "@/lib/server/base64-data-url";
import { assertTransparentImageBytes } from "../image-processing/output-validation";

export async function assertTransparentImageOutput(dataUrl: string) {
    const match = inlineImageData(dataUrl);
    if (!match) throw new Error("透明图片结果无法读取");
    await assertTransparentImageBytes(Buffer.from(match.data, "base64"));
}
