"use client";

import { useFormStatus } from "react-dom";
import type { ReactNode } from "react";

/**
 * 表单提交按钮：server action 进行中时禁用并显示 loading 态（.btn[aria-busy="true"]）。
 * Turnstile token 一次性，连点会让同一 token 被二次提交，被 Cloudflare 判 timeout-or-duplicate。
 */
export default function SubmitButton({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending ? "true" : undefined}
      className={className}
    >
      {children}
    </button>
  );
}
