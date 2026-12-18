"use client";

import { useEffect, useRef, useState } from "react";

type TurnstileApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id?: string) => void;
};
type HcaptchaApi = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
    hcaptcha?: HcaptchaApi;
  }
}

const TS_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const HC_SCRIPT_SRC = "https://js.hcaptcha.com/1/api.js?render=explicit";
// api.js 加载失败后的自动重试退避（毫秒）；用尽后降级到 hCaptcha（若配置）或显示「点击重试」。
const LOAD_RETRY_DELAYS = [800, 1600];
const LOAD_TIMEOUT_MS = 8000;
// 与登录站一致的失败自动切换节奏：Turnstile 报错/超时先给 10 秒宽限自恢复，
// 仍无 token 才切 hCaptcha，避免慢网下频繁把用户甩去做图片题。
const FALLBACK_GRACE_MS = 10000;

function loadScriptOnce(src: string, ready: () => boolean, label: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (err) {
        s.remove();
        reject(err);
      } else {
        resolve();
      }
    };
    const timer = window.setTimeout(() => finish(new Error(`${label} load timeout`)), LOAD_TIMEOUT_MS);
    s.async = true;
    s.defer = true;
    s.src = src;
    s.onload = () => (ready() ? finish() : finish(new Error(`${label} sdk missing after load`)));
    s.onerror = () => finish(new Error(`${label} load failed`));
    document.head.appendChild(s);
  });
}

function withRetry(load: () => Promise<void>, ready: () => boolean, label: string): Promise<void> {
  return (async () => {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= LOAD_RETRY_DELAYS.length; attempt++) {
      if (attempt > 0) await new Promise((r) => window.setTimeout(r, LOAD_RETRY_DELAYS[attempt - 1]));
      if (ready()) return;
      try {
        await load();
        if (ready()) return;
      } catch (err) {
        lastErr = err as Error;
      }
    }
    throw lastErr ?? new Error(`${label} load failed`);
  })();
}

type Status = "loading" | "verifying" | "ready" | "waiting" | "error" | "fallback" | "fallback-error";
type Provider = "turnstile" | "hcaptcha" | null;

/**
 * 人机验证小组件（显式渲染，兼容 App Router 客户端导航）。
 * - 优先 Turnstile；加载失败自动降级 hCaptcha（传入 hcaptchaSiteKey 时），两者都失败才显示「点击重试」。
 * - 无论用哪家，token 都写进表单的 cf-turnstile-response 字段，服务端统一校验（先 Turnstile 后 hCaptcha）。
 * - token 未就绪时拦截提交并提示，绝不把空 token 提交给服务端。
 * - 提交后 token 即失效；父级用 key（错误重定向携带时间戳）强制重挂载以获得新 token。
 */
export default function Turnstile({
  siteKey,
  action,
  hcaptchaSiteKey,
}: {
  siteKey: string;
  action: string;
  hcaptchaSiteKey?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const provider = useRef<Provider>(null);
  const fallbackTimer = useRef<number | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);
  // 回调存活标记用 ref：fallback effect 在 status 变为 verifying 时会 cleanup，
  // 若回调闭包捕获 effect 局部 alive，cleanup 后 alive 永远为 false，
  // hCaptcha 通过后 callback 直接 return，token 永不写入表单（口令门点提交无反应）。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 把 token 写进表单统一字段（供服务端读取与提交守卫识别）。
  function stashToken(token: string) {
    const form = hostRef.current?.closest("form");
    if (!form) return;
    const inputs = form.querySelectorAll<HTMLInputElement>('input[name="cf-turnstile-response"]');
    if (inputs.length === 0) {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "cf-turnstile-response";
      input.value = token;
      form.appendChild(input);
    } else {
      inputs.forEach((input) => {
        input.value = token;
      });
    }
  }

  useEffect(() => {
    let alive = true;
    setStatus("loading");
    provider.current = null;
    widgetId.current = null;
    const light =
      typeof document !== "undefined" && document.documentElement.classList.contains("light");

    function scheduleFallback() {
      if (!hcaptchaSiteKey || fallbackTimer.current) return;
      fallbackTimer.current = window.setTimeout(() => {
        fallbackTimer.current = null;
        if (alive) setStatus("fallback");
      }, FALLBACK_GRACE_MS);
    }
    function cancelFallback() {
      if (fallbackTimer.current) {
        window.clearTimeout(fallbackTimer.current);
        fallbackTimer.current = null;
      }
    }

    function renderHcaptcha() {
      if (provider.current === "hcaptcha" && widgetId.current) return;
      if (!alive || !hostRef.current || !hcaptchaSiteKey) {
        if (alive) setStatus("error");
        return;
      }
      if (!window.hcaptcha) {
        setStatus("error");
        return;
      }
      provider.current = "hcaptcha";
      widgetId.current = window.hcaptcha.render(hostRef.current, {
        sitekey: hcaptchaSiteKey,
        theme: light ? "light" : "dark",
        size: "flexible",
        language: "zh-CN",
        callback: (token: string) => {
          if (!mountedRef.current) return;
          stashToken(token);
          setStatus("ready");
        },
        "expired-callback": () => {
          if (!mountedRef.current) return;
          setStatus("verifying");
          if (widgetId.current && window.hcaptcha) {
            try { window.hcaptcha.reset(widgetId.current); } catch {}
          }
        },
        "error-callback": () => { if (mountedRef.current) setStatus("fallback-error"); },
      });
      setStatus("verifying");
    }

    const loadHcaptcha = () =>
      withRetry(() => loadScriptOnce(HC_SCRIPT_SRC, () => !!window.hcaptcha, "hCaptcha"),
        () => !!window.hcaptcha, "hCaptcha");

    withRetry(
      () => loadScriptOnce(TS_SCRIPT_SRC, () => !!window.turnstile, "Turnstile"),
      () => !!window.turnstile,
      "Turnstile"
    )
      .then(() => {
        if (!alive || !hostRef.current || !window.turnstile || widgetId.current) return;
        provider.current = "turnstile";
        widgetId.current = window.turnstile.render(hostRef.current, {
          sitekey: siteKey,
          action,
          theme: light ? "light" : "dark",
          language: "zh-cn",
          callback: (token: string) => {
            cancelFallback();
            if (token) stashToken(token);
            if (alive) setStatus("ready");
          },
          "error-callback": () => {
            // Turnstile 交互层报错：先给 10 秒宽限自恢复，仍失败才降级 hCaptcha。
            if (alive && hcaptchaSiteKey) scheduleFallback();
            else if (alive) setStatus("error");
          },
          "expired-callback": () => {
            if (!alive) return;
            setStatus("verifying");
            if (widgetId.current && window.turnstile) {
              try { window.turnstile.reset(widgetId.current); } catch {}
            }
          },
          "timeout-callback": () => {
            if (!alive) return;
            setStatus("verifying");
            if (hcaptchaSiteKey) scheduleFallback();
          },
        });
        setStatus("verifying");
      })
      .catch(() => {
        if (!alive) return;
        if (hcaptchaSiteKey) {
          setStatus("fallback");
          loadHcaptcha().then(renderHcaptcha).catch(() => { if (alive) setStatus("fallback-error"); });
        } else {
          setStatus("error");
        }
      });

    return () => {
      alive = false;
      cancelFallback();
      if (widgetId.current) {
        try {
          if (provider.current === "hcaptcha" && window.hcaptcha) window.hcaptcha.remove(widgetId.current);
          else if (window.turnstile) window.turnstile.remove(widgetId.current);
        } catch {}
        widgetId.current = null;
      }
    };
  }, [siteKey, action, hcaptchaSiteKey, attempt]);

  // status 进入 fallback 时挂载 hCaptcha（由 error-callback 触发，非加载失败路径）。
  useEffect(() => {
    if (status !== "fallback" || !hcaptchaSiteKey) return;
    const loadHcaptcha = () =>
      withRetry(() => loadScriptOnce(HC_SCRIPT_SRC, () => !!window.hcaptcha, "hCaptcha"),
        () => !!window.hcaptcha, "hCaptcha");
    if (provider.current === "hcaptcha") return;
    try {
      if (widgetId.current && window.turnstile) {
        window.turnstile.remove(widgetId.current);
        widgetId.current = null;
      }
    } catch {}
    loadHcaptcha().then(() => {
      if (!mountedRef.current || !hostRef.current || !window.hcaptcha) return;
      if (provider.current === "hcaptcha" && widgetId.current) return;
      provider.current = "hcaptcha";
      const light = typeof document !== "undefined" && document.documentElement.classList.contains("light");
      widgetId.current = window.hcaptcha.render(hostRef.current, {
        sitekey: hcaptchaSiteKey,
        theme: light ? "light" : "dark",
        size: "flexible",
        language: "zh-CN",
        callback: (token: string) => {
          if (!mountedRef.current) return;
          stashToken(token);
          setStatus("ready");
        },
        "expired-callback": () => {
          if (!mountedRef.current) return;
          setStatus("verifying");
          if (widgetId.current && window.hcaptcha) {
            try { window.hcaptcha.reset(widgetId.current); } catch {}
          }
        },
        "error-callback": () => { if (mountedRef.current) setStatus("fallback-error"); },
      });
      setStatus("verifying");
    }).catch(() => { if (mountedRef.current) setStatus("fallback-error"); });
  }, [status, hcaptchaSiteKey]);

  // 提交守卫：捕获阶段抢在 React 的 form action 之前，token 为空就拦下。
  useEffect(() => {
    const host = hostRef.current;
    const form = host?.closest("form");
    if (!form) return;
    const guard = (e: Event) => {
      const input = form.querySelector<HTMLInputElement>('input[name="cf-turnstile-response"]');
      if (input && input.value) return;
      const hc = form.querySelector<HTMLTextAreaElement | HTMLInputElement>(
        'textarea[name="h-captcha-response"], input[name="h-captcha-response"]'
      );
      if (hc && hc.value) {
        stashToken(hc.value);
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      setStatus((prev) => (prev === "error" || prev === "fallback-error" ? prev : "waiting"));
    };
    form.addEventListener("submit", guard, true);
    return () => form.removeEventListener("submit", guard, true);
  }, []);

  // 「人机验证尚未完成」提示 8 秒后自动消失，不一直挂在表单上。
  useEffect(() => {
    if (status !== "waiting") return;
    const t = window.setTimeout(() => {
      setStatus((prev) => (prev === "waiting" ? "verifying" : prev));
    }, 8000);
    return () => window.clearTimeout(t);
  }, [status]);

  const failing = status === "error" || status === "fallback-error";
  return (
    <>
      <div ref={hostRef} className="ct-turnstile" />
      {status === "loading" && (
        <p className="mono text-[11px] tracking-[0.15em] text-dim mt-1" role="status">
          人机验证加载中，请稍候…
        </p>
      )}
      {status === "fallback" && (
        <p className="mono text-[11px] tracking-[0.15em] text-dim mt-1" role="status">
          正在切换备用验证…
        </p>
      )}
      {status === "waiting" && (
        <p
          className="bg-white mt-2 rounded-md border border-[#e0666a]/40 px-3.5 py-2.5 text-[13px] leading-relaxed text-[#e0666a] shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_8px_24px_rgba(0,0,0,0.12)]"
          role="status"
        >
          人机验证尚未完成，请稍候再试
        </p>
      )}
      {failing && (
        <p className="mono text-[11px] tracking-[0.15em] text-[#e0666a] mt-1" role="status">
          人机验证加载失败，
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => setAttempt((n) => n + 1)}
          >
            点击重试
          </button>
        </p>
      )}
    </>
  );
}
