"use server";

import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { orderCode } from "@/lib/codes";
import { serializable, notifyTx } from "@/lib/transactions";
import type { Prisma } from "@prisma/client";

export async function auditTutorAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const tutorId = String(fd.get("tutorId") ?? "");
  const reviewedAt = String(fd.get("reviewedAt") ?? "");
  const decision = String(fd.get("decision") ?? "");
  const note = String(fd.get("note") ?? "").trim().slice(0,1800);
  if (decision !== "APPROVE" && decision !== "REJECT") redirect("/admin/audits?error=1");
  const saved = await serializable(async tx => {
    const tutor = await tx.tutorProfile.findUnique({where:{id:tutorId},include:{user:true}});
    if (!tutor || tutor.auditStatus !== "PENDING" || tutor.user.role !== "TUTOR" || tutor.updatedAt.toISOString() !== reviewedAt) return false;
    if (decision === "APPROVE" && (!tutor.studentCardUrl || !tutor.transcriptUrl)) return false;
    const changed = await tx.tutorProfile.updateMany({where:{id:tutorId,auditStatus:"PENDING",updatedAt:tutor.updatedAt},data:{
      auditStatus:decision === "APPROVE" ? "APPROVED":"REJECTED",auditNote:decision === "APPROVE" ? "" : note || "材料不清晰，请重新提交",
    }});
    if (!changed.count) return false;
    await notifyTx(tx,tutor.userId,"AUDIT",decision === "APPROVE" ? "恭喜！你的教员认证已通过，档案已进入公开教员库。" : `认证未通过：${note || "材料不清晰，请重新提交"}`,decision === "APPROVE" ? `/tutors/${tutorId}` : "/tutor/profile");
    await writeAdminAudit({actorId:admin.uid,actorName:admin.name,actorRole:admin.role,targetId:tutor.userId,targetEmail:tutor.user.email,targetRole:tutor.user.role,action:decision === "APPROVE" ? "AUDIT_TUTOR_APPROVE":"AUDIT_TUTOR_REJECT",detail:`tutor=${tutor.user.name}; note=${note}`},tx);
    return true;
  });
  if (!saved) redirect("/admin/audits?error=1");
  revalidatePath("/admin/audits");
  revalidatePath("/admin/logs");
  revalidatePath("/tutors");
  redirect(`/admin/audits?done=${decision === "APPROVE" ? "approve" : "reject"}`);
}

export async function reviewDemandAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const demandId = String(fd.get("demandId") ?? "");
  const decision = String(fd.get("decision") ?? "");
  const note = String(fd.get("note") ?? "").trim().slice(0,1800);
  if (decision !== "APPROVE" && decision !== "REJECT") redirect("/admin/demands?error=1");
  const saved = await serializable(async tx => {
    const demand = await tx.demand.findUnique({where:{id:demandId},include:{subject:true,parent:true}});
    if (!demand || demand.status !== "OPEN" || demand.reviewStatus !== "PENDING") return false;
    const changed = await tx.demand.updateMany({where:{id:demandId,status:"OPEN",reviewStatus:"PENDING"},data:{
      reviewStatus:decision === "APPROVE" ? "APPROVED":"REJECTED",auditNote:decision === "APPROVE" ? "" : note || "信息不完整",
    }});
    if (!changed.count) return false;
    await notifyTx(tx,demand.parentId,"DEMAND",decision === "APPROVE" ? `你的求教单 ${demand.code}（${demand.subject.name}）已通过审核，进入需求大厅。` : `求教单 ${demand.code} 审核未通过：${note || "信息不完整"}`,`/parent/demands/${demandId}`);
    await writeAdminAudit({actorId:admin.uid,actorName:admin.name,actorRole:admin.role,targetId:demand.parentId,targetEmail:demand.parent.email,targetRole:demand.parent.role,action:decision === "APPROVE" ? "REVIEW_DEMAND_APPROVE":"REVIEW_DEMAND_REJECT",detail:`demand=${demand.code}; note=${note}`},tx);
    return true;
  });
  if (!saved) redirect("/admin/demands?error=1");
  revalidatePath("/admin/demands");
  revalidatePath("/admin/logs");
  revalidatePath("/tutor/demands");
  redirect(`/admin/demands?done=${decision === "APPROVE" ? "approve" : "reject"}`);
}

export async function adminMatchAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const demandId = String(fd.get("demandId") ?? "");
  const tutorId = String(fd.get("tutorId") ?? "");
  const result = await serializable(async tx => {
    const demand = await tx.demand.findUnique({where:{id:demandId},include:{subject:true,parent:true}});
    const tutor = await tx.tutorProfile.findUnique({where:{id:tutorId},include:{user:true}});
    if (!demand || !tutor || demand.parent.role !== "PARENT" || demand.parent.rolePending || demand.parent.forcePasswordChange ||
        demand.status !== "OPEN" || demand.reviewStatus !== "APPROVED" || tutor.auditStatus !== "APPROVED" ||
        tutor.user.role !== "TUTOR" || tutor.user.rolePending || tutor.user.forcePasswordChange) return null;
    const claimed = await tx.demand.updateMany({where:{id:demandId,status:"OPEN",reviewStatus:"APPROVED"},data:{status:"MATCHED"}});
    if (!claimed.count) return null;
    // The selected tutor's pending application is accepted, never rejected alongside their order notification.
    await tx.application.updateMany({where:{demandId,tutorId,status:"PENDING"},data:{status:"ACCEPTED"}});
    const others = await tx.application.findMany({where:{demandId,status:"PENDING",tutorId:{not:tutorId}},include:{tutor:true}});
    await tx.application.updateMany({where:{demandId,status:"PENDING",tutorId:{not:tutorId}},data:{status:"REJECTED"}});
    const order = await tx.order.create({data:{code:orderCode(),demandId,parentId:demand.parentId,tutorId,status:"ACTIVE",matchSource:"ADMIN_RECOMMEND"}});
    await notifyTx(tx,demand.parentId,"ORDER",`平台为你的求教单 ${demand.code}（${demand.subject.name}）推荐了教员 ${tutor.user.name}，撮合单 ${order.code} 已建立。`,`/parent/orders/${order.id}`);
    await notifyTx(tx,tutor.userId,"ORDER",`平台推荐：你与需求 ${demand.code}（${demand.subject.name}）的撮合单 ${order.code} 已建立，请尽快与家长联系。`,`/tutor/orders/${order.id}`);
    for (const other of others) await notifyTx(tx,other.tutor.userId,"APPLICATION",`你对 ${demand.code}（${demand.subject.name}）的报名此次未能成行，感谢参与。`,"/tutor/applications");
    await writeAdminAudit({actorId:admin.uid,actorName:admin.name,actorRole:admin.role,targetId:demand.parentId,targetEmail:demand.parent.email,targetRole:demand.parent.role,action:"ADMIN_MATCH",detail:`order=${order.code}; demand=${demand.code}; tutor=${tutor.user.name}`},tx);
    return order;
  });
  if (!result) return;
  revalidatePath("/admin/recommends");
  revalidatePath("/admin/orders");
  revalidatePath("/admin/logs");
  redirect("/admin/recommends?done=1");
}

// ---------- 密码重置（运营后台）----------

// 生成 16 位强随机临时密码（大小写 + 数字 + 符号，避开易混淆字符）。
function genStrongPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*";
  const buf = randomBytes(16);
  let out = "";
  for (let i = 0; i < 16; i++) out += chars[buf[i] % chars.length];
  return out;
}

// 联动 loginapp（SSO 账号密码与 2FA 所在地）：重置密码 + 清 2FA + 强制改密 + 踢会话。
async function callLoginappReset(ssoSub: string | null, newPassword: string): Promise<boolean> {
  if (!ssoSub) return false;
  const token = process.env.LOGINAPP_ADMIN_TOKEN;
  if (!token) {
    console.error("[admin] LOGINAPP_ADMIN_TOKEN 未配置，无法联动 loginapp 重置 SSO 账号");
    return false;
  }
  try {
    const res = await fetch("http://127.0.0.1:3000/admin/api/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ssoSub, newPassword }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.error(`[admin] loginapp 重置失败: ${res.status}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[admin] loginapp 重置请求异常", e);
    return false;
  }
}

async function writeAdminAudit(data: {
  actorId:string; actorName:string; actorRole:string; targetId:string;
  targetEmail:string; targetRole:string; action:string; detail?:string;
}, tx: Pick<Prisma.TransactionClient,"adminAuditLog"> = db) {
  const h = await headers();
  const ip = h.get("x-real-ip") || h.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
  await tx.adminAuditLog.create({data:{...data,detail:(data.detail||"").slice(0,2000),ip}});
}

// 运营重置某用户密码：生成随机强密码；LOCAL 账号改本地哈希，SSO 账号联动 loginapp；
// 返回临时密码供一次性展示（绝不写日志 / 不进 URL）。禁止管理员重置自己。
export async function adminResetPasswordAction(
  fd: FormData
): Promise<{ ok: boolean; tempPassword?: string; error?: string }> {
  const admin = await requireRole("ADMIN");
  const targetId = String(fd.get("userId") ?? "").trim();
  if (!targetId) return { ok: false, error: "缺少用户标识" };
  if (targetId === admin.uid) return { ok: false, error: "不能重置自己的账号" };

  const target = await db.user.findUnique({ where: { id: targetId } });
  if (!target) return { ok: false, error: "用户不存在" };

  const newPw = genStrongPassword();
  // External SSO reset cannot share the DB transaction; do not retry it implicitly.
  if (target.authSource === "SSO") {
    const ok = await callLoginappReset(target.ssoSub, newPw);
    if (!ok) return { ok: false, error: "联动登录服务失败，请检查登录服务状态" };
  }
  const passwordHash = target.authSource === "SSO" ? null : await bcrypt.hash(newPw,10);
  await serializable(async tx => {
    await tx.user.update({where:{id:targetId},data:{
      sessionVersion:{increment:1},
      ...(passwordHash ? {passwordHash,forcePasswordChange:true}:{}),
    }});
    await notifyTx(tx,target.id,"SECURITY","您的登录密码已被平台管理员重置，请使用新密码登录。","/");
    await writeAdminAudit({actorId:admin.uid,actorName:admin.name,actorRole:admin.role,targetId:target.id,targetEmail:target.email,targetRole:target.role,action:"RESET_PASSWORD",detail:`authSource=${target.authSource}`},tx);
  });

  revalidatePath("/admin/users");
  revalidatePath("/admin/logs");
  // 仅返回临时密码用于一次性展示，绝不落盘日志或拼进跳转 URL
  return { ok: true, tempPassword: newPw };
}

// ---------- 删除用户（运营后台）----------

// 删除账号：前端二次点击确认（弹框核对对象后点确认删除）。
// 禁止管理员删除自己；删除前先清理其作为家长/教员产生的撮合单与发布的求教单，避免外键约束失败；
// 删除动作写入审计日志。删除不可逆。
export async function deleteUserAction(
  fd: FormData
): Promise<{ ok: boolean; error?: string }> {
  const admin = await requireRole("ADMIN");
  const targetId = String(fd.get("userId") ?? "").trim();
  if (!targetId) return { ok: false, error: "缺少用户标识" };
  if (targetId === admin.uid) return { ok: false, error: "不能删除自己的账号" };

  const deleted = await serializable(async tx => {
    const target = await tx.user.findUnique({where:{id:targetId},include:{tutorProfile:true}});
    if (!target) return false;
    const conditions = [{parentId:target.id},...(target.tutorProfile ? [{tutorId:target.tutorProfile.id}]:[])];
    const orders = await tx.order.findMany({where:{OR:conditions},include:{demand:true}});
    const demandCount = await tx.demand.count({where:{parentId:target.id}});
    const survivingTutors = new Set<string>();
    for (const order of orders) {
      if (order.tutorId !== target.tutorProfile?.id) survivingTutors.add(order.tutorId);
      if (order.parentId !== target.id && order.status === "ACTIVE") {
        await tx.demand.updateMany({where:{id:order.demandId,status:"MATCHED"},data:{status:"CLOSED"}});
        await notifyTx(tx,order.parentId,"ORDER",`撮合单 ${order.code} 对方账号已注销，需求已关闭，请联系平台。`,"/parent/demands");
      }
    }
    await tx.order.deleteMany({where:{OR:conditions}});
    await tx.demand.deleteMany({where:{parentId:target.id}});
    await tx.user.delete({where:{id:target.id}});
    for (const tutorId of survivingTutors) {
      const agg = await tx.review.aggregate({_avg:{rating:true},_count:{_all:true},where:{authorRole:"PARENT",order:{tutorId}}});
      await tx.tutorProfile.updateMany({where:{id:tutorId},data:{ratingAvg:agg._avg.rating??0,ratingCount:agg._count._all}});
    }
    await writeAdminAudit({actorId:admin.uid,actorName:admin.name,actorRole:admin.role,targetId:target.id,targetEmail:target.email,targetRole:target.role,action:"DELETE_USER",detail:`name=${target.name}; orders=${orders.length}; demands=${demandCount}`},tx);
    return true;
  });
  if (!deleted) return {ok:false,error:"用户不存在或已被删除"};

  revalidatePath("/admin/users");
  revalidatePath("/admin/logs");
  return { ok: true };
}

// ---------- 平台公告（运营后台）----------

function revalidateAnnouncements() {
  revalidatePath("/admin/announcements");
  revalidatePath("/admin/logs");
  revalidatePath("/");
  revalidatePath("/parent");
  revalidatePath("/tutor");
}

export async function saveAnnouncementAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const id = String(fd.get("id") ?? "");
  const title = String(fd.get("title") ?? "").trim().slice(0, 200);
  const content = String(fd.get("content") ?? "").trim().slice(0, 2000);
  const audienceRaw = String(fd.get("audience") ?? "ALL");
  const audience = ["ALL", "PARENT", "TUTOR"].includes(audienceRaw) ? audienceRaw : "ALL";
  const pinned = fd.get("pinned") === "on";
  const published = fd.get("published") === "on";
  if (!title || !content) redirect("/admin/announcements?error=1");

  const data = { title, content, audience, pinned, published, authorName: admin.name };
  await serializable(async tx => {
    const saved = id
      ? await tx.announcement.update({ where: { id }, data })
      : await tx.announcement.create({ data });
    await writeAdminAudit({
      actorId: admin.uid,
      actorName: admin.name,
      actorRole: admin.role,
      targetId: saved.id,
      targetEmail: "",
      targetRole: "ANNOUNCEMENT",
      action: id ? "ANNOUNCEMENT_UPDATE" : "ANNOUNCEMENT_CREATE",
      detail: `title=${title}; audience=${audience}; pinned=${pinned}; published=${published}`,
    },tx);
  });
  revalidateAnnouncements();
  redirect("/admin/announcements?saved=1");
}

export async function toggleAnnouncementAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const id = String(fd.get("id") ?? "");
  const field = String(fd.get("field") ?? "");
  await serializable(async tx => {
    const cur = await tx.announcement.findUnique({ where: { id } });
    if (!cur || (field !== "published" && field !== "pinned")) {
      return;
    }
    const next = field === "published" ? !cur.published : !cur.pinned;
    await tx.announcement.update({
      where: { id },
      data: field === "published" ? { published: next } : { pinned: next },
    });
    await writeAdminAudit({
      actorId: admin.uid,
      actorName: admin.name,
      actorRole: admin.role,
      targetId: id,
      targetEmail: "",
      targetRole: "ANNOUNCEMENT",
      action:
        field === "published"
          ? next
            ? "ANNOUNCEMENT_PUBLISH"
            : "ANNOUNCEMENT_UNPUBLISH"
          : "ANNOUNCEMENT_PIN",
      detail: `title=${cur.title}; ${field}=${next}`,
    },tx);
  });
  revalidateAnnouncements();
  redirect("/admin/announcements");
}

export async function deleteAnnouncementAction(fd: FormData) {
  const admin = await requireRole("ADMIN");
  const id = String(fd.get("id") ?? "");
  await serializable(async tx => {
    const cur = await tx.announcement.findUnique({ where: { id } });
    if (cur) {
      await tx.announcement.delete({ where: { id } });
      await writeAdminAudit({
        actorId: admin.uid,
        actorName: admin.name,
        actorRole: admin.role,
        targetId: id,
        targetEmail: "",
        targetRole: "ANNOUNCEMENT",
        action: "ANNOUNCEMENT_DELETE",
        detail: `title=${cur.title}`,
      },tx);
    }
  });
  revalidateAnnouncements();
  redirect("/admin/announcements");
}
