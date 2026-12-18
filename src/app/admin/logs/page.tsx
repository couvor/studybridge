import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { fmtDate } from "@/lib/constants";
import { ADMIN_ACTION_LABEL, adminActionLabel } from "@/lib/adminActions";
import Pagination, { parsePage } from "@/components/admin/Pagination";

export const metadata = { title: "操作日志 · 学桥" };

const PAGE_SIZE = 20;

export default async function AdminLogsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; action?: string; page?: string }>;
}) {
  await requireRole("ADMIN");
  const { q, action, page: pageRaw } = await searchParams;
  const keyword = (q ?? "").trim();
  const actionFilter =
    action && action in ADMIN_ACTION_LABEL ? action : undefined;
  const page = parsePage(pageRaw);

  const where = {
    ...(actionFilter ? { action: actionFilter } : {}),
    ...(keyword
      ? {
          OR: [
            { actorName: { contains: keyword } },
            { targetEmail: { contains: keyword } },
            { detail: { contains: keyword } },
            { action: { contains: keyword } },
          ],
        }
      : {}),
  };

  const [total, logs] = await Promise.all([
    db.adminAuditLog.count({ where }),
    db.adminAuditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);

  const filterHref = (a?: string) => {
    const sp = new URLSearchParams();
    if (keyword) sp.set("q", keyword);
    if (a) sp.set("action", a);
    const qs = sp.toString();
    return qs ? `/admin/logs?${qs}` : "/admin/logs";
  };

  return (
    <div className="space-y-8">
      <div>
        <p className="mono text-[10px] tracking-[0.32em] text-dim uppercase">Logs / 操作日志</p>
        <h1 className="font-serifcn font-black text-3xl mt-3">管理操作记录</h1>
        <p className="text-[13px] text-mute mt-2">
          运营后台的全部写操作都会留痕：认证与需求审核、人工撮合、重置密码、删除用户。
        </p>
      </div>

      <form className="flex flex-wrap gap-3 items-end" action="/admin/logs">
        <div>
          <label className="label" htmlFor="q">搜索操作人 / 目标 / 详情</label>
          <input
            id="q"
            name="q"
            defaultValue={keyword}
            className="input !w-64"
            placeholder="如：管理员姓名 / 邮箱 / 单号"
          />
        </div>
        {actionFilter && <input type="hidden" name="action" value={actionFilter} />}
        <button className="btn btn-sm">搜索</button>
        {(keyword || actionFilter) && (
          <Link href="/admin/logs" className="btn btn-sm">清除</Link>
        )}
      </form>

      <div className="flex flex-wrap gap-2">
        <Link href={filterHref()} className={`btn btn-sm ${!actionFilter ? "btn-primary" : ""}`}>全部</Link>
        {Object.entries(ADMIN_ACTION_LABEL).map(([code, label]) => (
          <Link
            key={code}
            href={filterHref(code)}
            className={`btn btn-sm ${actionFilter === code ? "btn-primary" : ""}`}
          >
            {label}
          </Link>
        ))}
      </div>

      <div className="overflow-x-auto card">
        <table className="tbl">
          <thead>
            <tr><th>时间</th><th>操作</th><th>操作人</th><th>目标</th><th>详情</th><th>IP</th></tr>
          </thead>
          <tbody>
            {logs.map((a) => (
              <tr key={a.id}>
                <td className="mono text-[11px] text-dim whitespace-nowrap">{fmtDate(a.createdAt)}</td>
                <td className="text-[13px] whitespace-nowrap">{adminActionLabel(a.action)}</td>
                <td className="text-mute whitespace-nowrap">{a.actorName}</td>
                <td className="mono text-[12px] text-dim">{a.targetEmail || "—"}</td>
                <td className="text-[12.5px] text-mute">{a.detail || "—"}</td>
                <td className="mono text-[11px] text-dim">{a.ip || "—"}</td>
              </tr>
            ))}
            {logs.length === 0 && (
              <tr><td colSpan={6} className="text-center text-dim py-10">没有符合条件的操作记录</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        basePath="/admin/logs"
        params={{ q: keyword || undefined, action: actionFilter }}
        page={page}
        total={total}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
