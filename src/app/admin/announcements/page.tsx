import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { fmtDate } from "@/lib/constants";
import Pagination, { parsePage } from "@/components/admin/Pagination";
import {
  saveAnnouncementAction,
  toggleAnnouncementAction,
  deleteAnnouncementAction,
} from "@/app/actions/admin";

const PAGE_SIZE = 10;

const AUDIENCE_LABEL: Record<string, string> = {
  ALL: "全部（首页+家长+教员）",
  PARENT: "仅家长端",
  TUTOR: "仅教员端",
};

export default async function AdminAnnouncements({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string; edit?: string; saved?: string; error?: string }>;
}) {
  await requireRole("ADMIN");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const page = parsePage(sp.page);

  const where = q
    ? {
        OR: [
          { title: { contains: q } },
          { content: { contains: q } },
        ],
      }
    : {};

  const [total, items, editing] = await Promise.all([
    db.announcement.count({ where }),
    db.announcement.findMany({
      where,
      orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    sp.edit
      ? db.announcement.findUnique({ where: { id: sp.edit } })
      : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-8">
      <div>
        <p className="mono text-[10px] tracking-[0.32em] text-dim uppercase">Announcements / 公告管理</p>
        <h1 className="font-serifcn font-black text-3xl mt-3">平台公告</h1>
        <p className="text-[13px] text-mute mt-2">
          发布后同步展示在首页（面向全部时）、家长端与教员端总览；下线后各端立即不再显示。
        </p>
      </div>

      {sp.saved && (
        <p className="card p-4 text-[13px] text-ok">已保存，公告已同步到对应端。</p>
      )}
      {sp.error && (
        <p className="card p-4 text-[13px] text-danger">保存失败：标题和内容不能为空。</p>
      )}

      <form action={saveAnnouncementAction} className="card p-6 space-y-4">
        <p className="mono text-[10px] tracking-[0.25em] text-dim uppercase">
          {editing ? "Edit / 编辑公告" : "New / 发布新公告"}
        </p>
        {editing && <input type="hidden" name="id" value={editing.id} />}
        <input
          name="title"
          required
          maxLength={120}
          defaultValue={editing?.title ?? ""}
          placeholder="公告标题"
          className="input"
        />
        <textarea
          name="content"
          required
          maxLength={2000}
          rows={4}
          defaultValue={editing?.content ?? ""}
          placeholder="公告内容"
          className="input"
        />
        <div className="flex flex-wrap items-center gap-4">
          <label className="text-[13px] text-mute flex items-center gap-2">
            面向
            <select name="audience" defaultValue={editing?.audience ?? "ALL"} className="input !w-auto">
              <option value="ALL">全部（首页+家长+教员）</option>
              <option value="PARENT">仅家长端</option>
              <option value="TUTOR">仅教员端</option>
            </select>
          </label>
          <label className="text-[13px] text-mute flex items-center gap-2 cursor-pointer">
            <input type="checkbox" name="pinned" defaultChecked={editing?.pinned ?? false} />
            置顶
          </label>
          <label className="text-[13px] text-mute flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              name="published"
              defaultChecked={editing ? editing.published : true}
            />
            立即发布（取消勾选为草稿/下线）
          </label>
          <span className="flex-1" />
          {editing && (
            <Link href="/admin/announcements" className="btn btn-ghost btn-sm">
              取消编辑
            </Link>
          )}
          <button className="btn btn-primary btn-sm">
            {editing ? "保存修改" : "发布公告"}
          </button>
        </div>
      </form>

      <form method="get" className="flex flex-wrap items-center gap-3">
        <input
          name="q"
          defaultValue={q}
          placeholder="搜索标题 / 内容"
          className="input !w-auto flex-1 min-w-[220px]"
        />
        <button className="btn btn-ghost btn-sm">搜索</button>
        {q && (
          <Link href="/admin/announcements" className="mono text-[11px] text-dim hover:text-fg">
            清除
          </Link>
        )}
      </form>

      {items.length === 0 ? (
        <div className="card p-12 text-center text-dim text-[13px]">
          {q ? "没有匹配的公告。" : "还没有公告，在上方发布第一条。"}
        </div>
      ) : (
        <ul className="space-y-4">
          {items.map((a) => (
            <li key={a.id} className="card p-6">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {a.pinned && <span className="badge badge-accent">置顶</span>}
                <span className={`badge ${a.published ? "badge-ok" : ""}`}>
                  {a.published ? "已发布" : "未发布"}
                </span>
                <h3 className="font-semibold text-[15px]">{a.title}</h3>
                <span className="mono text-[11px] text-dim">
                  {AUDIENCE_LABEL[a.audience] ?? a.audience} · {fmtDate(a.createdAt)}
                  {a.authorName ? ` · ${a.authorName}` : ""}
                </span>
              </div>
              <p className="text-[13px] leading-[1.9] text-mute mt-2 whitespace-pre-wrap">
                {a.content}
              </p>
              <div className="flex flex-wrap gap-2 mt-4">
                <Link href={`/admin/announcements?edit=${a.id}`} className="btn btn-ghost btn-sm">
                  编辑
                </Link>
                <form action={toggleAnnouncementAction}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="field" value="published" />
                  <button className="btn btn-ghost btn-sm">
                    {a.published ? "下线" : "发布"}
                  </button>
                </form>
                <form action={toggleAnnouncementAction}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="field" value="pinned" />
                  <button className="btn btn-ghost btn-sm">
                    {a.pinned ? "取消置顶" : "置顶"}
                  </button>
                </form>
                <form action={deleteAnnouncementAction}>
                  <input type="hidden" name="id" value={a.id} />
                  <button className="btn btn-ghost btn-sm text-danger">删除</button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      <Pagination
        page={page}
        total={total}
        pageSize={PAGE_SIZE}
        basePath="/admin/announcements"
        params={{ q: q || undefined }}
      />
    </div>
  );
}
