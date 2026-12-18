import { db } from "@/lib/db";
import { fmtDate } from "@/lib/constants";

/**
 * 平台公告展示（运营后台「公告管理」发布）。
 * audience: PUBLIC 首页只看面向全部的；PARENT/TUTOR 看全部 + 定向本端的。
 * 置顶优先，其次按发布时间倒序，最多 5 条；无公告时不渲染。
 */
export default async function Announcements({
  audience,
}: {
  audience: "PUBLIC" | "PARENT" | "TUTOR";
}) {
  const items = await db.announcement.findMany({
    where: {
      published: true,
      audience:
        audience === "PUBLIC" ? "ALL" : { in: ["ALL", audience] },
    },
    orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
    take: 5,
  });
  if (items.length === 0) return null;

  const card = (
    <section className="card p-6">
      <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase mb-4">
        Announcements / 平台公告
      </p>
      <ul className="space-y-4">
        {items.map((a) => (
          <li key={a.id} className="border-b border-line/60 pb-4 last:border-0 last:pb-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {a.pinned && <span className="badge badge-accent">置顶</span>}
              <h3 className="font-semibold text-[15px]">{a.title}</h3>
              <span className="mono text-[11px] text-dim">{fmtDate(a.createdAt)}</span>
            </div>
            <p className="text-[13px] leading-[1.9] text-mute mt-1.5 whitespace-pre-wrap">
              {a.content}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );

  // 首页需要自带分隔线与容器，且无公告时整段不出现
  if (audience === "PUBLIC") {
    return (
      <section className="border-t border-line">
        <div className="container-x py-10">{card}</div>
      </section>
    );
  }
  return card;
}
