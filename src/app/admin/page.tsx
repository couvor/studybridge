import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import TrendChart from "@/components/TrendChart";
import { adminActionLabel } from "@/lib/adminActions";
import {
  readSiteTotal,
  summarizeSiteTotal,
  formatTraffic,
  formatNum,
} from "@/lib/siteTotal";

const TREND_DAYS = 14;

function dayKey(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default async function AdminHome() {
  await requireRole("ADMIN");

  const site = summarizeSiteTotal(readSiteTotal());
  const latestSite = site.latest;

  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (TREND_DAYS - 1));

  const [
    pendingAudits,
    pendingDemands,
    openDemands,
    activeOrders,
    finishedOrders,
    tutorTotal,
    parentTotal,
    demandRows,
    orderRows,
    userRows,
    subjectGroups,
    orderStatusGroups,
    demandReviewGroups,
    tutorAuditGroups,
    topTutors,
    recentLogs,
  ] = await Promise.all([
    db.tutorProfile.count({ where: { auditStatus: "PENDING" } }),
    db.demand.count({ where: { reviewStatus: "PENDING" } }),
    db.demand.count({ where: { status: "OPEN", reviewStatus: "APPROVED" } }),
    db.order.count({ where: { status: "ACTIVE" } }),
    db.order.count({ where: { status: "FINISHED" } }),
    db.tutorProfile.count({ where: { auditStatus: "APPROVED" } }),
    db.user.count({ where: { role: "PARENT" } }),
    db.demand.findMany({
      where: { createdAt: { gte: since } },
      select: { createdAt: true },
    }),
    db.order.findMany({
      where: { startedAt: { gte: since } },
      select: { startedAt: true },
    }),
    db.user.findMany({
      where: { createdAt: { gte: since } },
      select: { createdAt: true },
    }),
    db.demand.groupBy({
      by: ["subjectId"],
      _count: { _all: true },
      orderBy: { _count: { subjectId: "desc" } },
      take: 8,
    }),
    db.order.groupBy({ by: ["status"], _count: { _all: true } }),
    db.demand.groupBy({ by: ["reviewStatus"], _count: { _all: true } }),
    db.tutorProfile.groupBy({ by: ["auditStatus"], _count: { _all: true } }),
    db.tutorProfile.findMany({
      where: { auditStatus: "APPROVED" },
      include: { user: true, _count: { select: { tutorOrders: true } } },
      orderBy: [{ ratingAvg: "desc" }, { ratingCount: "desc" }],
      take: 6,
    }),
    db.adminAuditLog.findMany({ orderBy: { createdAt: "desc" }, take: 5 }),
  ]);

  // 近 14 天趋势：按日聚合新增需求 / 撮合单 / 注册用户
  const labels: string[] = [];
  const buckets = new Map<string, { demands: number; orders: number; users: number }>();
  for (let i = 0; i < TREND_DAYS; i++) {
    const d = new Date(since);
    d.setDate(since.getDate() + i);
    const k = dayKey(d);
    labels.push(k);
    buckets.set(k, { demands: 0, orders: 0, users: 0 });
  }
  for (const r of demandRows) {
    const b = buckets.get(dayKey(r.createdAt));
    if (b) b.demands++;
  }
  for (const r of orderRows) {
    const b = buckets.get(dayKey(r.startedAt));
    if (b) b.orders++;
  }
  for (const r of userRows) {
    const b = buckets.get(dayKey(r.createdAt));
    if (b) b.users++;
  }
  const trend = labels.map((k) => buckets.get(k)!);

  // 科目需求分布
  const subjects = subjectGroups.length
    ? await db.subject.findMany({
        where: { id: { in: subjectGroups.map((g) => g.subjectId) } },
        select: { id: true, name: true },
      })
    : [];
  const subjectName = new Map(subjects.map((s) => [s.id, s.name]));
  const subjectDist = subjectGroups.map((g) => ({
    name: subjectName.get(g.subjectId) ?? "未知科目",
    value: g._count._all,
  }));
  const subjectTotal = subjectDist.reduce((a, b) => a + b.value, 0);
  const subjectMax = Math.max(1, ...subjectDist.map((s) => s.value));

  const countOf = (
    groups: readonly Record<string, unknown>[],
    key: string,
    field: string
  ): number => {
    const hit = groups.find((g) => g[field] === key);
    const c = hit?._count as { _all?: number } | undefined;
    return c?._all ?? 0;
  };

  const distributions = [
    {
      title: "撮合单状态",
      items: [
        { label: "进行中", value: countOf(orderStatusGroups, "ACTIVE", "status"), color: "var(--accent)" },
        { label: "已完结", value: countOf(orderStatusGroups, "FINISHED", "status"), color: "var(--ok)" },
        { label: "已取消", value: countOf(orderStatusGroups, "CANCELLED", "status"), color: "var(--dim)" },
      ],
    },
    {
      title: "需求审核状态",
      items: [
        { label: "待审核", value: countOf(demandReviewGroups, "PENDING", "reviewStatus"), color: "var(--warn)" },
        { label: "已通过", value: countOf(demandReviewGroups, "APPROVED", "reviewStatus"), color: "var(--ok)" },
        { label: "未通过", value: countOf(demandReviewGroups, "REJECTED", "reviewStatus"), color: "var(--danger)" },
      ],
    },
    {
      title: "教员认证状态",
      items: [
        { label: "待审核", value: countOf(tutorAuditGroups, "PENDING", "auditStatus"), color: "var(--warn)" },
        { label: "已认证", value: countOf(tutorAuditGroups, "APPROVED", "auditStatus"), color: "var(--ok)" },
        { label: "已驳回", value: countOf(tutorAuditGroups, "REJECTED", "auditStatus"), color: "var(--danger)" },
      ],
    },
  ];

  const queue = [
    { label: "认证审核", en: "TUTOR AUDITS", num: pendingAudits, href: "/admin/audits" },
    { label: "需求审核", en: "DEMAND REVIEWS", num: pendingDemands, href: "/admin/demands" },
  ];

  const stats = [
    { label: "认证教员", en: "TUTORS", num: tutorTotal },
    { label: "家长用户", en: "PARENTS", num: parentTotal },
    { label: "撮合中需求", en: "OPEN DEMANDS", num: openDemands },
    { label: "进行中撮合", en: "ACTIVE ORDERS", num: activeOrders },
    { label: "完成撮合", en: "FINISHED", num: finishedOrders },
  ];

  return (
    <div className="space-y-10">
      <div>
        <p className="mono text-[10px] tracking-[0.32em] text-dim uppercase">Dashboard / 看板</p>
        <h1 className="font-serifcn font-black text-3xl mt-3">运营总览</h1>
      </div>

      {queue.some((q) => q.num > 0) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {queue.filter((q) => q.num > 0).map((q) => (
            <Link key={q.en} href={q.href} className="card p-6 flex items-center justify-between group hover:border-line-strong transition-colors">
              <div>
                <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase">{q.en} / {q.label}</p>
                <p className="font-serifcn font-black text-2xl mt-2 text-accent-soft">{q.num} 项待处理</p>
              </div>
              <span className="mono text-dim group-hover:text-accent-soft transition-colors">→</span>
            </Link>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-5 border-x border-t border-line divide-x divide-line bg-surface rounded-[14px] overflow-hidden">
        {stats.map((st) => (
          <div key={st.en} className="p-6 border-b border-line">
            <p className="stat-num !text-[clamp(1.8rem,3vw,2.6rem)]">{st.num}</p>
            <p className="mono text-[9px] tracking-[0.2em] text-dim mt-3 leading-relaxed">{st.label} / {st.en}</p>
          </div>
        ))}
      </div>

      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase">
            Trend / 近 {TREND_DAYS} 天业务趋势
          </p>
          <div className="flex gap-4 text-[11px] text-mute">
            <span><i className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: "var(--accent)" }} />新增需求</span>
            <span><i className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: "var(--ok)" }} />新增撮合单</span>
            <span><i className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: "var(--warn)" }} />新增用户</span>
          </div>
        </div>
        <TrendChart
          labels={labels}
          series={[
            { name: "新增需求", color: "var(--accent)", values: trend.map((t) => t.demands) },
            { name: "新增撮合单", color: "var(--ok)", values: trend.map((t) => t.orders) },
            { name: "新增用户", color: "var(--warn)", values: trend.map((t) => t.users) },
          ]}
        />
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="card p-6">
          <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase mb-5">
            Subjects / 科目需求分布
          </p>
          {subjectDist.length === 0 ? (
            <p className="text-center text-dim text-[13px] py-8">暂无需求数据</p>
          ) : (
            <ul className="space-y-3.5">
              {subjectDist.map((s) => (
                <li key={s.name}>
                  <div className="flex items-baseline justify-between text-[13px] mb-1.5">
                    <span className="font-semibold">{s.name}</span>
                    <span className="mono text-[11px] text-dim">
                      {s.value} 单 · {subjectTotal ? Math.round((s.value / subjectTotal) * 100) : 0}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-line/60 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(4, (s.value / subjectMax) * 100)}%`,
                        background: "var(--accent)",
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card p-6 space-y-7">
          {distributions.map((dist) => {
            const total = dist.items.reduce((a, b) => a + b.value, 0);
            return (
              <div key={dist.title}>
                <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase mb-3">
                  {dist.title} / 共 {total}
                </p>
                <div className="flex h-3 rounded-full overflow-hidden bg-line/60">
                  {dist.items.map((it) =>
                    it.value > 0 ? (
                      <div
                        key={it.label}
                        style={{
                          width: `${(it.value / Math.max(1, total)) * 100}%`,
                          background: it.color,
                        }}
                      />
                    ) : null
                  )}
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-1.5 mt-2.5 text-[12px] text-mute">
                  {dist.items.map((it) => (
                    <span key={it.label}>
                      <i className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: it.color }} />
                      {it.label} {it.value}
                      {total ? `（${Math.round((it.value / total) * 100)}%）` : ""}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="card p-6">
          <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase mb-5">
            Top Tutors / 高分教员 Top6
          </p>
          {topTutors.length === 0 ? (
            <p className="text-center text-dim text-[13px] py-8">暂无认证教员</p>
          ) : (
            <ul className="space-y-3">
              {topTutors.map((t, i) => (
                <li key={t.id} className="flex items-center gap-3 text-[13px]">
                  <span className="mono text-[11px] text-dim w-5">{i + 1}</span>
                  <span className="font-semibold flex-1 min-w-0 truncate">
                    {t.user.name}
                    <span className="text-dim font-normal"> · {t.university || "—"}</span>
                  </span>
                  <span className="mono text-[11px] text-dim">{t._count.tutorOrders} 单</span>
                  <span className="mono text-[12px] text-accent-soft">
                    {t.ratingCount ? `${t.ratingAvg.toFixed(1)} 分` : "暂无评价"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card p-6">
          <div className="flex items-center justify-between mb-5">
            <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase">
              Recent Logs / 最近操作
            </p>
            <Link href="/admin/logs" className="mono text-[11px] text-accent-soft hover:underline">
              全部日志 →
            </Link>
          </div>
          {recentLogs.length === 0 ? (
            <p className="text-center text-dim text-[13px] py-8">暂无操作记录</p>
          ) : (
            <ul className="space-y-3 text-[13px]">
              {recentLogs.map((a) => (
                <li key={a.id} className="flex items-baseline gap-3">
                  <span className="badge shrink-0">{adminActionLabel(a.action)}</span>
                  <span className="flex-1 min-w-0 truncate text-mute">{a.detail || a.targetEmail}</span>
                  <span className="mono text-[11px] text-dim shrink-0">{a.actorName}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {latestSite && (
        <div className="card-2 p-6">
          <div className="flex items-center justify-between mb-4">
            <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase">Site Traffic / 站点访问（site_total）</p>
            <Link href="/admin/analytics" className="mono text-[11px] text-accent-soft hover:underline">查看趋势 →</Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            {[
              { l: "今日 UV", v: latestSite.uv },
              { l: "今日 IP", v: latestSite.ip },
              { l: "今日 PV", v: latestSite.pv },
              { l: "今日请求", v: latestSite.request },
              { l: "今日流量", v: formatTraffic(latestSite.traffic) },
            ].map((x) => (
              <div key={x.l}>
                <p className="stat-num !text-[clamp(1.5rem,2.4vw,2.1rem)]">{typeof x.v === "number" ? formatNum(x.v) : x.v}</p>
                <p className="mono text-[9px] tracking-[0.18em] text-dim mt-2">{x.l}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card-2 p-6">
        <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase mb-3">Tips / 运营手册</p>
        <ul className="space-y-2 text-[13px] leading-[1.9] text-mute">
          <li>· 撮合质量即产品：需求审核后，可到「人工撮合」为家长直接推荐合适的认证教员。</li>
          <li>· 认证材料仅你与教员本人可见，核验时注意学生证姓名与注册姓名一致。</li>
          <li>· 现阶段全站免费（服务费 ¥0），未来切换一次性中介费只需调整 Order 的 feeType 字段。</li>
        </ul>
      </div>
    </div>
  );
}
