"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { setSessionCookie, clearSessionCookie, homeByRole, cookieSecure, getSession } from "@/lib/auth";
import { signGate, GATE_COOKIE, SESSION_COOKIE } from "@/lib/jwt";
import { verifyTurnstile } from "@/lib/turnstile";
import { safeInternalPath } from "@/lib/safePath";
import { clientIp, rateLimit } from "@/lib/rateLimit";

export async function gateAction(fd: FormData) {
  const pwd = String(fd.get("password") ?? "");
  const nextRaw = String(fd.get("next") ?? "/");
  // 仅接受站内路径（safeInternalPath 同时排除 //、/\ 等协议相对开放重定向）
  const safeNext = safeInternalPath(nextRaw);
  const qs =
    (safeNext !== "/" ? `next=${encodeURIComponent(safeNext)}&` : "") + `t=${Date.now()}`;
  if (!rateLimit(`gate:${await clientIp()}`, 20, 5 * 60_000)) {
    redirect(`/gate?error=3&${qs}`);
  }
  if (!(await verifyTurnstile(fd.get("cf-turnstile-response"), "sb-gate"))) {
    redirect(`/gate?error=2&${qs}`);
  }
  if (!process.env.GATE_PASSWORD || pwd !== process.env.GATE_PASSWORD) {
    redirect(`/gate?error=1&${qs}`);
  }
  const jar = await cookies();
  jar.set(GATE_COOKIE, await signGate(), {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    maxAge: 60 * 60 * 24 * 30,
    path: "/",
  });
  redirect(safeNext);
}

// 与真实用户哈希同规格的占位哈希：账号不存在时也走一次 bcrypt 比较，消除时序差（防账号枚举）
const DUMMY_HASH = "$2b$10$YQwWT/xELFx8KmvdsyzAcuh68hB1LyJNV8GLJUFsBNe/HI36RaZ.C";

export async function loginAction(fd: FormData) {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  if (!rateLimit(`login:${await clientIp()}`, 10, 5 * 60_000)) {
    redirect(`/login?error=7&t=${Date.now()}`);
  }
  if (!(await verifyTurnstile(fd.get("cf-turnstile-response"), "sb-login"))) {
    redirect(`/login?error=2&t=${Date.now()}`);
  }
  const user = await db.user.findUnique({ where: { email } });
  if (user && user.authSource === "SSO") {
    // SSO 账号必须走明旸账号登录，本地密码不可用
    redirect(`/login?error=3&t=${Date.now()}`);
  }
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    redirect(`/login?error=1&t=${Date.now()}`);
  }
  // 管理员刚重置过密码 → 标记必须改密，由 middleware 强制跳转到改密页。
  await setSessionCookie({
    uid: user.id,
    role: user.role as "PARENT" | "TUTOR" | "ADMIN",
    name: user.name,
    sv: user.sessionVersion,
    ...(user.forcePasswordChange ? { mcp: true } : {}),
  });
  redirect(user.forcePasswordChange ? "/account/change-password" : homeByRole(user.role));
}

export async function registerAction(fd: FormData) {
  const role = String(fd.get("role") ?? "PARENT") === "TUTOR" ? "TUTOR" : "PARENT";
  const name = String(fd.get("name") ?? "").trim();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const phone = String(fd.get("phone") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const back = (code: string) =>
    redirect(`/register?role=${role}&error=${code}&t=${Date.now()}`);

  if (!rateLimit(`register:${await clientIp()}`, 5, 60 * 60_000)) {
    return back("ratelimit");
  }
  if (!(await verifyTurnstile(fd.get("cf-turnstile-response"), "sb-register"))) {
    return back("captcha");
  }
  if (!name || name.length > 191 || !email || email.length > 191 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !password) return back("empty");
  if (password.length < 8 || Buffer.byteLength(password,"utf8") > 72) return back("short");
  const exists = await db.user.findUnique({ where: { email } });
  if (exists) return back("exists");

  const user = await db.user.create({
    data: {
      role,
      email,
      name,
      phone,
      passwordHash: await bcrypt.hash(password, 10),
      ...(role === "TUTOR" ? { tutorProfile: { create: {} } } : {}),
    },
  });
  await setSessionCookie({ uid: user.id, role: user.role as "PARENT" | "TUTOR", name: user.name, sv: user.sessionVersion });
  redirect(role === "TUTOR" ? "/tutor/profile" : "/parent");
}

export async function logoutAction() {
  const jar = await cookies();
  // 退出要清干净：会话、站点门禁、SSO 握手态，否则下次访问仍免门禁/免密
  jar.delete(SESSION_COOKIE);
  jar.delete(GATE_COOKIE);
  jar.delete("sb_sso_state");
  jar.delete("sb_sso_anon");
  // 联动注销明旸账号会话（真·重新认证：下次登录需重走密码 + 动态口令）；
  // login 服务校验回跳白名单后回到学桥。env 缺失时降级为本地退出。
  const issuer = process.env.SSO_ISSUER;
  const origin = process.env.SITE_ORIGIN;
  if (issuer && origin) {
    redirect(`${issuer}/logout?next=${encodeURIComponent(origin + "/")}`);
  }
  redirect("/");
}

// SSO 首登选角色（家长 / 教员）：仅待选状态可用，选择后写入会话
export async function chooseRoleAction(fd: FormData) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!s.rp) redirect(homeByRole(s.role));
  const role = String(fd.get("role") ?? "PARENT") === "TUTOR" ? "TUTOR" : "PARENT";
  if (s.mcp) redirect("/account/change-password");
  const changed = await db.$transaction(async tx => {
    const claim = await tx.user.updateMany({
      where: { id: s.uid, rolePending: true, sessionVersion: s.sv, authSource: "SSO" },
      data: { role, rolePending: false, sessionVersion: { increment: 1 } },
    });
    if (!claim.count) return false;
    if (role === "TUTOR") await tx.tutorProfile.upsert({ where: {userId: s.uid}, create: {userId: s.uid}, update: {} });
    return true;
  });
  if (!changed) redirect("/login");
  await setSessionCookie({ uid: s.uid, role, name: s.name, sv: s.sv + 1 });
  redirect(homeByRole(role));
}

// 管理员重置本地账号后，强制用户首次登录改密。
export async function changePasswordAction(fd: FormData) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!s.mcp) redirect(s.rp ? "/welcome" : homeByRole(s.role));
  const newPw = String(fd.get("password") ?? "");
  const newPw2 = String(fd.get("password2") ?? "");
  if (newPw.length < 8 || Buffer.byteLength(newPw,"utf8") > 72 || newPw !== newPw2) {
    redirect("/account/change-password?error=1");
  }
  const changed = await db.user.updateMany({
    where: { id: s.uid, sessionVersion: s.sv, forcePasswordChange: true, authSource: "LOCAL" },
    data: { passwordHash: await bcrypt.hash(newPw, 10), forcePasswordChange: false, sessionVersion: { increment: 1 } },
  });
  if (!changed.count) redirect("/login");
  // 重新签发会话（去掉 mcp 标记），即可正常进入系统
  await setSessionCookie({ uid: s.uid, role: s.role, name: s.name, sv: s.sv + 1 });
  redirect(homeByRole(s.role));
}
