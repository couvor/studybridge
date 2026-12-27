import { createHmac, timingSafeEqual } from "node:crypto";
import { materialExt } from "./materials";

export const MAX_MATERIAL_SIZE = 10 * 1024 * 1024;
export type MaterialKind = "card" | "transcript";
type Receipt = { uid: string; kind: MaterialKind; name: string; size: number; exp: number };

const secret = () => {
  if (!process.env.AUTH_SECRET) throw new Error("AUTH_SECRET is not set");
  return process.env.AUTH_SECRET;
};
const mac = (value: string) => createHmac("sha256", secret()).update("studybridge-upload-v1:").update(value).digest();

export function createUploadReceipt(receipt: Receipt) {
  const encoded = Buffer.from(JSON.stringify(receipt)).toString("base64url");
  return encoded + "." + mac(encoded).toString("base64url");
}
export function readUploadReceipt(token: string, uid: string, kind: MaterialKind): Receipt | null {
  if (token.length > 2048) return null;
  try {
    const [encoded, signature, extra] = token.split(".");
    if (!encoded || !signature || extra !== undefined) return null;
    const expected = mac(encoded), actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) return null;
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Receipt;
    if (value.uid !== uid || value.kind !== kind || value.exp < Date.now() || !validSize(value.size) ||
        !/^staging-(card|transcript)-[a-f0-9]{32}\.[a-z0-9]+$/.test(value.name) ||
        !value.name.startsWith(`staging-${kind}-`) || !materialExt(value.name)) return null;
    return value;
  } catch { return null; }
}
export function validSize(size: unknown): size is number {
  return typeof size === "number" && Number.isInteger(size) && size > 0 && size <= MAX_MATERIAL_SIZE;
}
// Validate container signatures, not merely the browser-supplied MIME. This is not malware scanning.
export function validMaterialBytes(buffer: Buffer, ext: string): boolean {
  if (!validSize(buffer.length)) return false;
  if (ext === ".png") return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (ext === ".jpg" || ext === ".jpeg") return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === ".gif") return ["GIF87a","GIF89a"].includes(buffer.subarray(0,6).toString("ascii"));
  if (ext === ".webp") return buffer.subarray(0,4).toString("ascii") === "RIFF" && buffer.subarray(8,12).toString("ascii") === "WEBP";
  if (ext === ".pdf") return buffer.subarray(0,5).toString("ascii") === "%PDF-";
  return false;
}
