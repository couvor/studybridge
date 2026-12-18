/** 管理操作日志的动作代码 → 中文标签（全量记录运营后台的写操作）。 */
export const ADMIN_ACTION_LABEL: Record<string, string> = {
  AUDIT_TUTOR_APPROVE: "教员认证通过",
  AUDIT_TUTOR_REJECT: "教员认证驳回",
  REVIEW_DEMAND_APPROVE: "需求审核通过",
  REVIEW_DEMAND_REJECT: "需求审核驳回",
  ADMIN_MATCH: "人工撮合",
  RESET_PASSWORD: "重置密码",
  DELETE_USER: "删除用户",
  ANNOUNCEMENT_CREATE: "发布公告",
  ANNOUNCEMENT_UPDATE: "编辑公告",
  ANNOUNCEMENT_PUBLISH: "公告上线",
  ANNOUNCEMENT_UNPUBLISH: "公告下线",
  ANNOUNCEMENT_PIN: "公告置顶变更",
  ANNOUNCEMENT_DELETE: "删除公告",
};

export function adminActionLabel(action: string): string {
  return ADMIN_ACTION_LABEL[action] ?? action;
}
