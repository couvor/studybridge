"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { demandCode, orderCode } from "@/lib/codes";
import { rateLimit } from "@/lib/rateLimit";
import { serializable, notifyTx } from "@/lib/transactions";

export async function createDemandAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const subjectId = String(fd.get("subjectId") ?? "");
  const learnerGrade = String(fd.get("learnerGrade") ?? "").trim().slice(0,191);
  const mode = String(fd.get("mode") ?? "ONLINE") === "OFFLINE" ? "OFFLINE" : "ONLINE";
  const region = String(fd.get("region") ?? "").trim().slice(0,191);
  const frequency = String(fd.get("frequency") ?? "").trim().slice(0,191);
  const budgetNote = String(fd.get("budgetNote") ?? "").trim().slice(0,2000);
  const description = String(fd.get("description") ?? "").trim().slice(0, 2000);

  if (!rateLimit(`demand:${s.uid}`, 10, 60 * 60_000)) redirect("/parent/demands/new?error=3");
  if (!subjectId || !learnerGrade) redirect("/parent/demands/new?error=1");

  const demand = await serializable(async tx => {
    const subject = await tx.subject.findUnique({ where: { id: subjectId } });
    if (!subject) return null;
    const created = await tx.demand.create({ data: {
      code: demandCode(), parentId: s.uid, subjectId, learnerGrade, mode, region, frequency,
      budgetNote, description, status: "OPEN", reviewStatus: "PENDING",
    }});
    const admins = await tx.user.findMany({ where: {role:"ADMIN"}, select:{id:true} });
    for (const admin of admins) await notifyTx(tx, admin.id, "DEMAND", `新需求 ${created.code}（${subject.name}）待审核`, "/admin/demands");
    return created;
  });
  if (!demand) redirect("/parent/demands/new?error=1");
  redirect(`/parent/demands/${demand.id}?created=1`);
}

export async function closeDemandAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const id = String(fd.get("demandId") ?? "");
  await serializable(async tx => {
    const demand = await tx.demand.findUnique({ where:{id}, include:{subject:true} });
    if (!demand || demand.parentId !== s.uid || demand.status !== "OPEN") return;
    const claimed = await tx.demand.updateMany({ where:{id,parentId:s.uid,status:"OPEN"}, data:{status:"CLOSED"} });
    if (!claimed.count) return;
    const apps = await tx.application.findMany({ where:{demandId:id,status:"PENDING"}, include:{tutor:true} });
    await tx.application.updateMany({where:{demandId:id,status:"PENDING"},data:{status:"REJECTED"}});
    for (const app of apps) await notifyTx(tx,app.tutor.userId,"DEMAND",`你报名的需求 ${demand.code}（${demand.subject.name}）已被家长关闭。`,"/tutor/applications");
  });
  revalidatePath(`/parent/demands/${id}`);
  revalidatePath("/parent/demands");
  revalidatePath("/tutor/applications");
}

export async function acceptApplicationAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const applicationId = String(fd.get("applicationId") ?? "");
  const order = await serializable(async tx => {
    const app = await tx.application.findUnique({ where:{id:applicationId}, include:{demand:{include:{subject:true}},tutor:{include:{user:true}}} });
    if (!app || app.demand.parentId !== s.uid || app.demand.status !== "OPEN" ||
        app.demand.reviewStatus !== "APPROVED" || app.status !== "PENDING" ||
        app.tutor.auditStatus !== "APPROVED" || app.tutor.user.role !== "TUTOR" ||
        app.tutor.user.rolePending || app.tutor.user.forcePasswordChange) return null;
    const claimed = await tx.demand.updateMany({where:{id:app.demandId,parentId:s.uid,status:"OPEN",reviewStatus:"APPROVED"},data:{status:"MATCHED"}});
    if (!claimed.count) return null;
    // Any competing status mutation must force a transaction rollback, not leave MATCHED without an order.
    const selected = await tx.application.updateMany({where:{id:applicationId,status:"PENDING"},data:{status:"ACCEPTED"}});
    if (!selected.count) throw new Error("Application state changed during matching");
    const others = await tx.application.findMany({where:{demandId:app.demandId,status:"PENDING"},include:{tutor:true}});
    await tx.application.updateMany({where:{demandId:app.demandId,status:"PENDING"},data:{status:"REJECTED"}});
    const created = await tx.order.create({data:{
      code:orderCode(), demandId:app.demandId,parentId:s.uid,tutorId:app.tutorId,status:"ACTIVE",matchSource:"PARENT_ACCEPT",
    }});
    await notifyTx(tx,app.tutor.userId,"ORDER",`恭喜！家长已接受你对 ${app.demand.code}（${app.demand.subject.name}）的报名，撮合单 ${created.code} 已建立。`,`/tutor/orders/${created.id}`);
    for (const other of others) await notifyTx(tx,other.tutor.userId,"APPLICATION",`你对 ${app.demand.code}（${app.demand.subject.name}）的报名此次未能成行，感谢参与。`,"/tutor/applications");
    return created;
  });
  if (!order) return;
  redirect(`/parent/orders/${order.id}?matched=1`);
}

export async function rejectApplicationAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const applicationId = String(fd.get("applicationId") ?? "");
  const demandId = await serializable(async tx => {
    const app = await tx.application.findUnique({where:{id:applicationId},include:{demand:{include:{subject:true}},tutor:true}});
    if (!app || app.demand.parentId !== s.uid || app.demand.status !== "OPEN" || app.status !== "PENDING") return null;
    const claim = await tx.application.updateMany({where:{id:applicationId,status:"PENDING"},data:{status:"REJECTED"}});
    if (!claim.count) return null;
    await notifyTx(tx,app.tutor.userId,"APPLICATION",`你对 ${app.demand.code}（${app.demand.subject.name}）的报名此次未能成行，感谢参与。`,"/tutor/applications");
    return app.demandId;
  });
  if (demandId) revalidatePath(`/parent/demands/${demandId}`);
}
