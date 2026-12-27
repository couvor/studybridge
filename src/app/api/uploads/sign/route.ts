import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { cosConfigured, presignPutUrl } from "@/lib/cos";
import { materialExt, materialContentType } from "@/lib/materials";
import { randomBytes } from "node:crypto";
import { createUploadReceipt, validSize, type MaterialKind } from "@/lib/uploadPolicy";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

// 教员认证材料的直传签名：仅登录教员可申请；对象名由服务端生成（客户端不可指定）
// 返回 { configured: false } 时前端回退为随表单提交（服务端中转/本地）。
const KINDS = new Set(["card", "transcript"]);

export async function POST(req: Request) {
  const session = await getSession();
  if (!session || session.rp || session.mcp) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (session.role !== "TUTOR") return NextResponse.json({ error: "forbidden" }, { status: 403 });

  if (!rateLimit(`upload-sign:${session.uid}`, 20, 60 * 60_000)) return NextResponse.json({ error: "rate-limit" }, { status: 429 });
  let body: { kind?: string; filename?: string; size?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad-request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({error:"bad-request"},{status:400});
  const kind = String(body.kind ?? "");
  if (!validSize(body.size)) return NextResponse.json({error:"bad-size"},{status:400});
  const filename = String(body.filename ?? "");
  if (!KINDS.has(kind)) return NextResponse.json({ error: "bad-kind" }, { status: 400 });

  const ext = materialExt(filename);
  if (!ext) {
    return NextResponse.json({ error: "bad-ext", hint: "仅支持 JPG / PNG / GIF / WebP / PDF" }, { status: 400 });
  }
  // 预签名绑定 Content-Type：上传时必须带一致的类型头，COS 侧强约束
  const contentType = materialContentType(ext);

  if (!cosConfigured()) {
    return NextResponse.json({ configured: false });
  }

  const name = `staging-${kind}-${randomBytes(16).toString("hex")}${ext}`;
  try {
    const uploadUrl = await presignPutUrl(name, contentType, body.size);
    return NextResponse.json({ configured: true, key: createUploadReceipt({uid:session.uid,kind:kind as MaterialKind,name,size:body.size,exp:Date.now()+30*60_000}), uploadUrl, contentType, expiresIn: 300 });
  } catch (err) {
    console.warn("[cos] presign failed:", (err as Error).message);
    return NextResponse.json({ error: "sign-failed" }, { status: 500 });
  }
}
