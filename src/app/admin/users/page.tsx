import Link from "next/link";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { fmtDate } from "@/lib/constants";
import ResetPasswordButton from "@/components/admin/ResetPasswordButton";
import DeleteUserButton from "@/components/admin/DeleteUserButton";
import Pagination, { parsePage } from "@/components/admin/Pagination";

export const metadata = { title: "用户管理 · 学桥" };

const PAGE_SIZE = 20;

const ROLE_BADGE: Record<string, { label: string; cls: string }> = {
  PARENT: { label: "家长", cls: "badge" },
  TUTOR: { label: "教员", cls: "badge badge-accent" },
  ADMIN: { label: "运营", cls: "badge badge-warn" },
};

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ role?: string; q?: string; page?: string; deleted?: string }>;
}) {
  const admin = await requireRole("ADMIN");
  const { role, q, page: pageRaw, deleted } = await searchParams;
  const filter = role && ["PARENT", "TUTOR", "ADMIN"].includes(role) ? role : undefined;
  const keyword = (q ?? "").trim();
  const page = parsePage(pageRaw);

  const where = {
    ...(filter ? { role: filter } : {}),
    ...(keyword
      ? {
          OR: [
            { name: { contains: keyword } },
            { email: { contains: keyword } },
            { phone: { contains: keyword } },
          ],
        }
      : {}),
  };

  const [total, users] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({
      where,
      include: { tutorProfile: { include: { subjects: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
  ]);

  const roleHref = (r?: string) => {
    const sp = new URLSearchParams();
    if (keyword) sp.set("q", keyword);
    if (r) sp.set("role", r);
    const qs = sp.toString();
    return qs ? `/admin/users?${qs}` : "/admin/users";
  };

  return (
    <div className="space-y-8">
      <div>
        <p className="mono text-[10px] tracking-[0.32em] text-dim uppercase">Users / 用户管理</p>
        <h1 className="font-serifcn font-black text-3xl mt-3">注册用户</h1>
      </div>

      {deleted === "1" && (
        <div className="card-2 border-l-2 !border-l-accent px-5 py-4">
          <p className="text-[13.5px]">用户已删除，相关档案、求教单与撮合单已一并清理（审计日志已记录）。</p>
        </div>
      )}

      <form className="flex flex-wrap gap-3 items-end" action="/admin/users">
        <div>
          <label className="label" htmlFor="q">搜索姓名 / 邮箱 / 电话</label>
          <input
            id="q"
            name="q"
            defaultValue={keyword}
            className="input !w-64"
            placeholder="如：张三 / example@mail.com"
          />
        </div>
        {filter && <input type="hidden" name="role" value={filter} />}
        <button className="btn btn-sm">搜索</button>
        {(keyword || filter) && (
          <Link href="/admin/users" className="btn btn-sm">清除</Link>
        )}
      </form>

      <div className="flex flex-wrap gap-2">
        <Link href={roleHref()} className={`btn btn-sm ${!filter ? "btn-primary" : ""}`}>全部</Link>
        <Link href={roleHref("PARENT")} className={`btn btn-sm ${filter === "PARENT" ? "btn-primary" : ""}`}>家长</Link>
        <Link href={roleHref("TUTOR")} className={`btn btn-sm ${filter === "TUTOR" ? "btn-primary" : ""}`}>教员</Link>
        <Link href={roleHref("ADMIN")} className={`btn btn-sm ${filter === "ADMIN" ? "btn-primary" : ""}`}>运营</Link>
      </div>

      <div className="overflow-x-auto card">
        <table className="tbl">
          <thead>
            <tr><th>姓名</th><th>角色</th><th>邮箱</th><th>电话</th><th>教员信息</th><th>注册时间</th><th>操作</th></tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td className="font-semibold">{u.name}</td>
                <td><span className={ROLE_BADGE[u.role]?.cls}>{ROLE_BADGE[u.role]?.label}</span></td>
                <td className="mono text-[12px] text-dim">{u.email}</td>
                <td className="mono text-[12px] text-dim">{u.phone || "—"}</td>
                <td className="text-[12.5px] text-mute">
                  {u.tutorProfile
                    ? `${u.tutorProfile.university || "—"} · ${u.tutorProfile.grade || "—"} · ${u.tutorProfile.subjects.map((x) => x.name).slice(0, 3).join(" / ")}`
                    : "—"}
                </td>
                <td className="mono text-[11px] text-dim">{fmtDate(u.createdAt)}</td>
                <td>
                  <div className="flex flex-wrap items-center gap-2">
                    <ResetPasswordButton
                      userId={u.id}
                      userName={u.name}
                      disabled={u.id === admin.uid}
                    />
                    <DeleteUserButton
                      userId={u.id}
                      userName={u.name}
                      userEmail={u.email}
                      disabled={u.id === admin.uid}
                    />
                  </div>
                </td>
              </tr>
            ))}
            {users.length === 0 && (
              <tr><td colSpan={7} className="text-center text-dim py-10">没有符合条件的用户</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Pagination
        basePath="/admin/users"
        params={{ q: keyword || undefined, role: filter }}
        page={page}
        total={total}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
