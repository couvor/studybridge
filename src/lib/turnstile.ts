// 人机验证服务端校验：优先 Cloudflare Turnstile，失败自动回退 hCaptcha。
//
// 密钥在 /www/wwwroot/studybridge/.env：
//   TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY
//   HCAPTCHA_SITE_KEY / HCAPTCHA_SECRET_KEY（可选；未配置则只用 Turnstile）
//
// 设计要点：
// - 两种服务的 token 不通用。前端在 Turnstile 挂件加载/校验失败时降级渲染 hCaptcha，
//   并把 token 写进同一个字段（cf-turnstile-response），服务端拿到 token 后先试 Turnstile，
//   失败再用同一 token 试 hCaptcha，任一成功即放行。调用方无需感知用哪家。
// - Turnstile 强制校验 action 与 hostname；hCaptcha 校验 success + hostname 为本域或父域
//   （密钥可能注册在根域 mingyanginfo.com，siteverify 回传的是注册域名而非访问主机）。
// - 生产缺 Turnstile secret 时 fail-closed；本地开发无密钥放行。

import { createHash } from "node:crypto";

const TEST_SECRET = "1x0000000000000000000000000000000AA";

// 诊断用 token 指纹：只落 sha256 前 8 位与长度，不记 token 原文
// （token 是一次性凭证，原文等价于密码；指纹用于判断是否同一个旧 token 被反复提交）。
function tokenFingerprint(token: FormDataEntryValue | null): string {
  if (typeof token !== "string" || !token) return "empty";
  const hash = createHash("sha256").update(token).digest("hex").slice(0, 8);
  return `len=${token.length},fp=${hash}`;
}

function allowedHostnames(): string[] {
  const raw = process.env.TURNSTILE_ALLOWED_HOSTNAMES ?? "x.mingyanginfo.com";
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// hCaptcha 回传的 hostname 是创建密钥时绑定的域名（可能为主域 mingyanginfo.com），
// 允许本站主机及其父域，拒绝其它一切域名。
function hcaptchaHostOk(reported: unknown): boolean {
  if (typeof reported !== "string" || !reported) return false;
  const r = reported.toLowerCase().replace(/\.$/, "");
  const site = (process.env.SITE_ORIGIN ?? "https://x.mingyanginfo.com");
  let host: string;
  try {
    host = new URL(site).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    host = "x.mingyanginfo.com";
  }
  if (r === host) return true;
  const parts = host.split(".");
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(i).join(".");
    if (parent.includes(".") && r === parent) return true;
  }
  return false;
}

async function verifyTurnstileOnly(
  token: string,
  expectedAction: string,
  secret: string
): Promise<boolean> {
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn(`[turnstile] siteverify http ${res.status}`);
      return false;
    }
    const data = (await res.json()) as {
      success: boolean;
      action?: string;
      hostname?: string;
      "error-codes"?: string[];
    };
    if (secret === TEST_SECRET) return process.env.NODE_ENV !== "production" && data.success === true;
    if (data.success !== true) {
      console.warn(
        `[turnstile] verify failed: ${JSON.stringify(data["error-codes"] ?? [])} token(${tokenFingerprint(token)}) expectedAction="${expectedAction}"`
      );
      return false;
    }
    if (expectedAction && data.action !== expectedAction) {
      console.warn(
        `[turnstile] action mismatch: got "${data.action}", expected "${expectedAction}" token(${tokenFingerprint(token)})`
      );
      return false;
    }
    const hosts = allowedHostnames();
    if (hosts.length === 0 || !data.hostname || !hosts.includes(data.hostname.toLowerCase())) {
      console.warn(`[turnstile] hostname rejected: "${data.hostname ?? ""}"`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[turnstile] siteverify error: ${(err as Error).message}`);
    return false;
  }
}

async function verifyHcaptchaOnly(token: string): Promise<boolean> {
  const secret = process.env.HCAPTCHA_SECRET_KEY;
  if (!secret || secret.includes("__REPLACE_ME__")) return false;
  try {
    const res = await fetch("https://hcaptcha.com/siteverify", {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn(`[hcaptcha] siteverify http ${res.status}`);
      return false;
    }
    const data = (await res.json()) as {
      success: boolean;
      hostname?: string;
      "error-codes"?: string[];
    };
    if (data.success !== true) {
      console.warn(`[hcaptcha] verify failed: ${JSON.stringify(data["error-codes"] ?? [])} token(${tokenFingerprint(token)})`);
      return false;
    }
    if (!hcaptchaHostOk(data.hostname)) {
      console.warn(`[hcaptcha] hostname rejected: "${data.hostname}"`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[hcaptcha] siteverify error: ${(err as Error).message}`);
    return false;
  }
}

/**
 * 统一人机校验：先 Turnstile，失败则回退 hCaptcha。
 * 调用方传入表单里的 token 字段（前端降级时 hCaptcha token 也写在该字段）。
 * 返回值保持 boolean，原有三处调用点无需改动。
 */
export async function verifyTurnstile(
  token: FormDataEntryValue | null,
  expectedAction: string
): Promise<boolean> {
  const tsSecret = process.env.TURNSTILE_SECRET_KEY;
  const hcConfigured = !!process.env.HCAPTCHA_SECRET_KEY && !process.env.HCAPTCHA_SECRET_KEY.includes("__REPLACE_ME__");

  if (!tsSecret && !hcConfigured) {
    if (process.env.NODE_ENV === "production") {
      console.error("[captcha] no TURNSTILE_SECRET_KEY or HCAPTCHA_SECRET_KEY in production — failing closed");
      return false;
    }
    return true;
  }
  if (!token || typeof token !== "string" || token.length < 10 || token.length > 8192) {
    console.warn(`[captcha] invalid token (${tokenFingerprint(token)}) expectedAction="${expectedAction}"`);
    return false;
  }

  // 1) Turnstile 优先
  if (tsSecret && (await verifyTurnstileOnly(token, expectedAction, tsSecret))) return true;

  // 2) 回退 hCaptcha
  if (hcConfigured && (await verifyHcaptchaOnly(token))) {
    console.warn(`[captcha] passed via hCaptcha fallback expectedAction="${expectedAction}"`);
    return true;
  }
  return false;
}

// 语义化别名，便于新代码显式表达"统一人机校验"。
export const verifyCaptcha = verifyTurnstile;
