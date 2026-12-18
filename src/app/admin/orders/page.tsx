import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { ORDER_STATUS, fmtDate } from "@/lib/constants";
import Pagination, { parsePage } from "@/components/admin/Pagination";

export const metadata = { title: "订单总览 · 学桥" };

const PAGE_SIZE = 20;

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  await requireRole("ADMIN");
  const { q, status, page: pageRaw } = await searchParams;
  const keyword = (q ?? "").trim();
  const filter =
    status && ["ACTIVE", "FINISHED", "CANCELLED"].includes(status)
      ? status
      : undefined;
  const page = parsePage(pageRaw);

  const where = {
    ...(filter ? { status: filter } : {}),
    ...(keyword
      ? {
          OR: [
            { code: { contains: keyword } },
            { parent: { name: { contains: keyword } } },
            { tutor: { user: { name: { contains: keyword } } } },
            { demand: { subject: { name: { contains: keyword } } } },
            { demand: { code: { contains: keyword } } },
          ],
        }
      : {}),
  };

  const [total, orders] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      include: {
        parent: true,
        tutor: { include: { user: true } },
        demand: { include: { subject: true } },
        _count: { select: { lessonLogs: true, reviews: true } },
      },
      orderBy: { startedAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);

  const statusHref = (s?: string) => {
    const sp = new URLSearchParams();
    if (keyword) sp.set("q", keyword);
    if (s) sp.set("status", s);
    const qs = sp.toString();
    return qs ? `/admin/orders?${qs}` : "/admin/orders";
  };

  return (
    <div className="space-y-8">
      <div>
        <p className="mono text-[10px] tracking-[0.32em] text-dim uppercase">Orders / 订单总览</p>
        <h1 className="font-serifcn font-black text-3xl mt-3">全部撮合单</h1>
      </div>

      <form className="flex flex-wrap gap-3 items-end" action="/admin/orders">
        <div>
          <label className="label" htmlFor="q">搜索单号 / 家长 / 教员 / 科目</label>
          <input
            id="q"
            name="q"
            defaultValue={keyword}
            className="input !w-64"
            placeholder="如：单号 / 数学 / 姓名"
          />
        </div>
        {filter && <input type="hidden" name="status" value={filter} />}
        <button className="btn btn-sm">搜索</button>
        {(keyword || filter) && (
          <Link href="/admin/orders" className="btn btn-sm">清除</Link>
        )}
      </form>

      <div className="flex flex-wrap gap-2">
        <Link href={statusHref()} className={`btn btn-sm ${!filter ? "btn-primary" : ""}`}>全部</Link>
        {Object.entries(ORDER_STATUS).map(([code, s]) => (
          <Link
            key={code}
            href={statusHref(code)}
            className={`btn btn-sm ${filter === code ? "btn-primary" : ""}`}
          >
            {s.label}
          </Link>
        ))}
      </div>

      <div className="overflow-x-auto card">
        <table className="tbl">
          <thead>
            <tr><th>单号</th><th>科目 / 学员</th><th>家长</th><th>教员</th><th>来源</th><th>服务费</th><th>课时</th><th>评价</th><th>状态</th><th>开始</th></tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td className="mono text-[12px]">{o.code}</td>
                <td>{o.demand.subject.name}<span className="text-dim"> · {o.demand.learnerGrade}</span></td>
                <td className="text-mute">{o.parent.name}</td>
                <td className="text-mute">{o.tutor.user.name}</td>
                <td className="text-dim text-[12px]">{o.matchSource === "ADMIN_RECOMMEND" ? "平台推荐" : "家长接受"}</td>
                <td className="mono text-[12px] text-dim">¥{o.feeAmount.toFixed(0)}</td>
                <td className="mono text-[12px]">{o._count.lessonLogs} 次</td>
                <td className="mono text-[12px]">{o._count.reviews}/2</td>
                <td><span className={ORDER_STATUS[o.status]?.cls}>{ORDER_STATUS[o.status]?.label}</span></td>
                <td className="mono text-[11px] text-dim">{fmtDate(o.startedAt)}</td>
              </tr>
            ))}
            {orders.length === 0 && (
              <tr><td colSpan={10} className="text-center text-dim py-10">没有符合条件的撮合单</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        basePath="/admin/orders"
        params={{ q: keyword || undefined, status: filter }}
        page={page}
        total={total}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
