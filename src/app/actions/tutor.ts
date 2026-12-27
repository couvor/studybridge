"use server";

import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { cosConfigured, putObjectBuffer, inspectObject, getObjectBuffer } from "@/lib/cos";
import { materialExt, materialContentType } from "@/lib/materials";
import { rateLimit } from "@/lib/rateLimit";
import { serializable, notifyTx } from "@/lib/transactions";
import { MAX_MATERIAL_SIZE, readUploadReceipt, validMaterialBytes, validSize } from "@/lib/uploadPolicy";

const UPLOAD_DIR = path.join(process.cwd(), "uploads");

async function saveMaterial(buffer: Buffer, ext: string, kind: "card" | "transcript"): Promise<string> {
  if (!validMaterialBytes(buffer, ext)) throw new Error("材料内容与文件类型不符，或超过 10MB");
  // The final key is different from the presigned staging key, so a still-valid PUT URL cannot modify approved material.
  const name = `${kind}-${randomBytes(16).toString("hex")}${ext}`;
  if (cosConfigured()) await putObjectBuffer(name, buffer, materialContentType(ext)).catch(() => { throw new Error("材料保存失败，请稍后重试"); });
  else {
    await mkdir(UPLOAD_DIR, { recursive: true });
    await writeFile(path.join(UPLOAD_DIR, name), buffer, { flag: "wx" });
  }
  return name;
}

async function resolveUpload(fd: FormData, kind: "card" | "transcript", uid: string): Promise<string> {
  const field = kind === "card" ? "studentCard" : "transcript";
  const token = String(fd.get(kind === "card" ? "studentCardKey" : "transcriptKey") ?? "").trim();
  if (token) {
    const receipt = readUploadReceipt(token, uid, kind);
    if (!cosConfigured() || !receipt) throw new Error("上传凭证无效或已过期，请重新上传");
    const ext = materialExt(receipt.name);
    if (!ext) throw new Error("材料类型错误");
    const meta = await inspectObject(receipt.name).catch(() => { throw new Error("材料不存在或暂时无法读取，请重新上传"); });
    if (meta.size !== receipt.size || !validSize(meta.size) || meta.contentType !== materialContentType(ext)) throw new Error("材料不存在或大小、类型不符");
    const buffer = await getObjectBuffer(receipt.name, MAX_MATERIAL_SIZE).catch(() => { throw new Error("材料读取失败，请重新上传"); });
    if (buffer.length !== receipt.size) throw new Error("材料大小已变化，请重新上传");
    return saveMaterial(buffer, ext, kind);
  }
  const file = fd.get(field);
  if (file == null || (file instanceof File && file.size === 0)) return "";
  if (!(file instanceof File)) throw new Error("材料格式错误");
  if (!validSize(file.size)) throw new Error("文件超过 10MB 上限");
  const ext = materialExt(file.name);
  if (!ext) throw new Error("仅支持 JPG / PNG / GIF / WebP / PDF");
  return saveMaterial(Buffer.from(await file.arrayBuffer()), ext, kind);
}

export async function updateTutorProfileAction(fd: FormData) {
  const s = await requireRole("TUTOR");
  const profile = await db.tutorProfile.findUnique({ where: { userId: s.uid } });
  if (!profile) return;

  if (!rateLimit(`profile-update:${s.uid}`, 30, 60 * 60_000)) redirect("/tutor/profile?error=upload&msg=提交过于频繁");
  const university = String(fd.get("university") ?? "").trim().slice(0,191);
  const major = String(fd.get("major") ?? "").trim().slice(0,191);
  const grade = String(fd.get("grade") ?? "").trim().slice(0,191);
  const bio = String(fd.get("bio") ?? "").trim().slice(0,2000);
  const availableTime = String(fd.get("availableTime") ?? "").trim().slice(0,2000);
  const region = String(fd.get("region") ?? "").trim().slice(0,191);
  const mode = ["ONLINE", "OFFLINE", "BOTH"].includes(String(fd.get("mode"))) ? String(fd.get("mode")) : "BOTH";
  const subjectIds = fd.getAll("subjects").map(String).filter(Boolean);
  const phone = String(fd.get("phone") ?? "").trim();
  if (phone && !/^[0-9+\-\s]{6,20}$/.test(phone)) redirect("/tutor/profile?error=upload&msg=联系电话格式错误");
  const name = String(fd.get("name") ?? "").trim().slice(0,191);

  let cardName = "";
  let transcriptName = "";
  try {
    cardName = await resolveUpload(fd, "card", s.uid);
    transcriptName = await resolveUpload(fd, "transcript", s.uid);
  } catch (err) {
    // 文件过大 / 扩展名不在白名单：回档案页提示，不静默丢弃
    redirect(`/tutor/profile?error=upload&msg=${encodeURIComponent((err as Error).message)}`);
  }

  // 新材料或认证身份字段修改时重审；其余文本编辑不重置状态。
  const hasNewMaterial = !!(cardName || transcriptName);

  await serializable(async tx => {
    const current = await tx.tutorProfile.findUnique({ where: {userId:s.uid}, include:{user:true} });
    if (!current) return;
    // Changes to verified identity invalidate certification; biographies/schedule edits do not.
    const identityChanged = university !== current.university || major !== current.major || grade !== current.grade || (!!name && name !== current.user.name);
    const needsAudit = hasNewMaterial || identityChanged;
    const subjects = subjectIds.length ? await tx.subject.findMany({where:{id:{in:subjectIds}}}) : [];
    await tx.tutorProfile.update({where:{userId:s.uid},data:{
      university,major,grade,bio,availableTime,region,mode,
      ...(cardName ? {studentCardUrl:cardName} : {}),
      ...(transcriptName ? {transcriptUrl:transcriptName} : {}),
      ...(needsAudit ? {auditStatus:"PENDING",auditNote:""} : {}),
      subjects:{set:subjects.map(x=>({id:x.id}))},
    }});
    if (phone || name) await tx.user.update({where:{id:s.uid},data:{...(name ? {name}:{}),...(phone ? {phone}:{})}});
    if (needsAudit && (cardName || current.studentCardUrl) && (transcriptName || current.transcriptUrl)) {
      const admins = await tx.user.findMany({where:{role:"ADMIN"},select:{id:true}});
      for (const admin of admins) await notifyTx(tx,admin.id,"AUDIT",`教员 ${s.name} 更新了认证档案，待审核。`,"/admin/audits");
    }
  });

  revalidatePath("/tutor/profile");
  revalidatePath(`/tutors/${profile.id}`);
  redirect("/tutor/profile?saved=1");
}

export async function applyToDemandAction(fd: FormData) {
  const s = await requireRole("TUTOR");
  const demandId = String(fd.get("demandId") ?? "");
  const message = String(fd.get("message") ?? "").trim().slice(0, 500);
  if (!rateLimit(`apply:${s.uid}`,20,60*60_000)) return;
  const applied = await serializable(async tx => {
    const profile = await tx.tutorProfile.findUnique({where:{userId:s.uid}});
    if (!profile || profile.auditStatus !== "APPROVED") return false;
    const demand = await tx.demand.findUnique({where:{id:demandId},include:{subject:true}});
    if (!demand || demand.status !== "OPEN" || demand.reviewStatus !== "APPROVED") return false;
    const existing = await tx.application.findUnique({where:{demandId_tutorId:{demandId,tutorId:profile.id}}});
    if (existing && existing.status !== "REJECTED") return false;
    if (existing) {
      const changed = await tx.application.updateMany({where:{id:existing.id,status:"REJECTED"},data:{message,status:"PENDING"}});
      if (!changed.count) return false;
    } else {
      const created = await tx.application.createMany({data:[{demandId,tutorId:profile.id,message}],skipDuplicates:true});
      if (!created.count) return false;
    }
    await notifyTx(tx,demand.parentId,"APPLICATION",`你的求教单 ${demand.code}（${demand.subject.name}）收到 ${s.name} 的报名，快去看看吧。`,`/parent/demands/${demandId}`);
    return true;
  });
  if (!applied) return;
  revalidatePath("/tutor/demands");
  revalidatePath("/tutor/applications");
  revalidatePath(`/parent/demands/${demandId}`);
  redirect(`/tutor/demands?applied=${demandId}`);
}

export async function withdrawApplicationAction(fd: FormData) {
  const s = await requireRole("TUTOR");
  const applicationId = String(fd.get("applicationId") ?? "");
  await serializable(async tx => {
    const profile = await tx.tutorProfile.findUnique({where:{userId:s.uid}});
    if (!profile) return;
    const app = await tx.application.findUnique({where:{id:applicationId},include:{demand:true}});
    if (!app || app.tutorId !== profile.id || app.status !== "PENDING" || app.demand.status !== "OPEN") return;
    await tx.application.deleteMany({where:{id:applicationId,tutorId:profile.id,status:"PENDING"}});
  });
  revalidatePath("/tutor/applications");
  revalidatePath("/tutor/demands");
}

export async function submitTutorReviewAction(fd: FormData) {
  const s = await requireRole("TUTOR");
  const orderId = String(fd.get("orderId") ?? "");
  const rating = Number(fd.get("rating"));
  const comment = String(fd.get("comment") ?? "").trim().slice(0,2000);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return;
  await serializable(async tx => {
    const profile = await tx.tutorProfile.findUnique({where:{userId:s.uid}});
    if (!profile) return;
    const order = await tx.order.findUnique({where:{id:orderId}});
    if (!order || order.tutorId !== profile.id || order.status !== "FINISHED") return;
    const created = await tx.review.createMany({data:[{orderId,authorRole:"TUTOR",rating,comment}],skipDuplicates:true});
    if (!created.count) return;
    await notifyTx(tx,order.parentId,"REVIEW",`撮合单 ${order.code} 收到一条教员评价（${rating} 星）。`,`/parent/orders/${orderId}`);
  });
  revalidatePath(`/tutor/orders/${orderId}`);
  revalidatePath(`/parent/orders/${orderId}`);
}
