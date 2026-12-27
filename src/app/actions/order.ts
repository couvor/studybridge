"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { serializable, notifyTx } from "@/lib/transactions";

export async function addLessonLogAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const orderId = String(fd.get("orderId") ?? "");
  const date = new Date(String(fd.get("date") ?? ""));
  const hours = Number(String(fd.get("hours") ?? "0"));
  const feedback = String(fd.get("feedback") ?? "").trim().slice(0,2000);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(hours) || hours <= 0 || hours > 24) return;

  await serializable(async tx => {
    const order = await tx.order.findUnique({where:{id:orderId},include:{tutor:true}});
    if (!order || order.parentId !== s.uid || order.status !== "ACTIVE") return;
    await tx.lessonLog.create({data:{orderId,date,hours,feedback}});
    await notifyTx(tx,order.tutor.userId,"LESSON",`撮合单 ${order.code} 有一条新的课时记录（${hours} 小时）。`,`/tutor/orders/${orderId}`);
  });
  revalidatePath(`/parent/orders/${orderId}`);
  revalidatePath(`/tutor/orders/${orderId}`);
}

async function transitionOrder(fd: FormData, status: "FINISHED" | "CANCELLED") {
  const s = await requireRole("PARENT");
  const orderId = String(fd.get("orderId") ?? "");
  await serializable(async tx => {
    const order = await tx.order.findUnique({where:{id:orderId},include:{tutor:true}});
    if (!order || order.parentId !== s.uid || order.status !== "ACTIVE") return;
    const claim = await tx.order.updateMany({where:{id:orderId,parentId:s.uid,status:"ACTIVE"},data:{status,finishedAt:new Date()}});
    if (!claim.count) return;
    await tx.demand.update({where:{id:order.demandId},data:{status:"CLOSED"}});
    await notifyTx(tx,order.tutor.userId,"ORDER",status === "FINISHED" ? `撮合单 ${order.code} 已由家长结束，别忘了写下你的评价。` : `撮合单 ${order.code} 已被家长取消。`,`/tutor/orders/${orderId}`);
  });
  revalidatePath(`/parent/orders/${orderId}`);
  revalidatePath("/parent/orders");
  revalidatePath(`/tutor/orders/${orderId}`);
}

export async function finishOrderAction(fd: FormData) { await transitionOrder(fd,"FINISHED"); }
export async function cancelOrderAction(fd: FormData) { await transitionOrder(fd,"CANCELLED"); }

export async function submitReviewAction(fd: FormData) {
  const s = await requireRole("PARENT");
  const orderId = String(fd.get("orderId") ?? "");
  const rating = Number(fd.get("rating"));
  const comment = String(fd.get("comment") ?? "").trim().slice(0,2000);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return;
  const tutorId = await serializable(async tx => {
    const order = await tx.order.findUnique({where:{id:orderId},include:{tutor:true}});
    if (!order || order.parentId !== s.uid || order.status !== "FINISHED") return null;
    const inserted = await tx.review.createMany({data:[{orderId,authorRole:"PARENT",rating,comment}],skipDuplicates:true});
    if (!inserted.count) return null;
    const agg = await tx.review.aggregate({_avg:{rating:true},_count:{_all:true},where:{authorRole:"PARENT",order:{tutorId:order.tutorId}}});
    await tx.tutorProfile.update({where:{id:order.tutorId},data:{ratingAvg:agg._avg.rating ?? 0,ratingCount:agg._count._all}});
    await notifyTx(tx,order.tutor.userId,"REVIEW",`撮合单 ${order.code} 收到一条家长评价（${rating} 星）。`,`/tutor/orders/${orderId}`);
    return order.tutorId;
  });
  if (tutorId) revalidatePath(`/tutors/${tutorId}`);
  revalidatePath(`/parent/orders/${orderId}`);
}
