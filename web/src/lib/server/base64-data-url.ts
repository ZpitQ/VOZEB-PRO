// V8 can exhaust its regexp stack when a repeated capture spans a multi-MB image.
// Match only the header; validate payloads by searching for disallowed characters.
export function splitBase64DataUrl(value: string, header = /^data:([^;,]+);base64$/) {
    const comma = value.indexOf(",");
    if (comma < 0 || comma === value.length - 1) return;
    const match = header.exec(value.slice(0, comma));
    if (match) return { mimeType: match[1], data: value.slice(comma + 1) };
}

export function singleLineBase64DataUrl(value: string, header?: RegExp) {
    const inline = splitBase64DataUrl(value, header);
    if (inline && !/[\r\n\u2028\u2029]/.test(inline.data)) return inline;
}

export function inlineImageData(value: string, allowLineBreaks = false) {
    const inline = splitBase64DataUrl(value, /^data:(image\/[a-z0-9.+-]+);base64$/i);
    const invalid = allowLineBreaks ? /[^a-z0-9+/=\r\n]/i : /[^a-z0-9+/=]/i;
    if (inline && !invalid.test(inline.data)) return inline;
}

export function inlinePngMask(value: string) {
    const inline = splitBase64DataUrl(value, /^data:(image\/png);base64$/);
    if (!inline) return;
    const body = inline.data.replace(/={1,2}$/, "");
    if (body && !/[^A-Za-z0-9+/]/.test(body)) return inline.data;
}
