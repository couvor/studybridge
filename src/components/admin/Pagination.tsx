import Link from "next/link";

/** 解析 ?page= 参数，非法值回退到第 1 页。 */
export function parsePage(raw?: string): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/**
 * 后台列表分页条：显示总数与当前页，上一页/下一页保留已有查询参数
 * （搜索词、筛选条件），只替换 page。
 */
export default function Pagination({
  basePath,
  params = {},
  page,
  total,
  pageSize,
}: {
  basePath: string;
  params?: Record<string, string | undefined>;
  page: number;
  total: number;
  pageSize: number;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(page, totalPages);

  const href = (p: number) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v) sp.set(k, v);
    }
    if (p > 1) sp.set("page", String(p));
    const qs = sp.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="mono text-[11px] tracking-[0.15em] text-dim">
        共 {total} 条 · 第 {current} / {totalPages} 页
      </p>
      <div className="flex gap-2">
        {current > 1 ? (
          <Link href={href(current - 1)} className="btn btn-sm">← 上一页</Link>
        ) : (
          <span className="btn btn-sm opacity-40 pointer-events-none">← 上一页</span>
        )}
        {current < totalPages ? (
          <Link href={href(current + 1)} className="btn btn-sm">下一页 →</Link>
        ) : (
          <span className="btn btn-sm opacity-40 pointer-events-none">下一页 →</span>
        )}
      </div>
    </div>
  );
}
