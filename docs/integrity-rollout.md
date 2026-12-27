# 学桥完整性修复分支：合并与上线前检查

本分支针对 GitHub main `d17ca44` 的独立审查。**不要直接部署本分支或用它覆盖上海服务器。** 另一个 Work 任务报告已经在上海服务器部署新版（含 App、头像迁移、产品检索和比较等尚未推送的改动）。先取得该线上版本的源代码、Git 提交、迁移清单，将其推送或提交到独立分支；再逐项合并本分支并重复测试。特别留意 `User` / `Review` schema、App API 中所有身份与撮合写入路径、同名动作及已有迁移。旧 GitHub 版本没有新 App 路由，因此不能声称本补丁覆盖线上 App。

## 1. 数据库与会话

由具备权限的维护人员备份生产库，而且先在脱敏副本验证迁移和回滚。以下为只读预检 SQL，不从本分支自动连接或执行生产数据操作：

```sql
SELECT COUNT(*) AS duplicate_review_groups
FROM (
  SELECT orderId, authorRole
  FROM Review
  GROUP BY orderId, authorRole HAVING COUNT(*) > 1
) AS duplicate_groups;

SELECT COLUMN_NAME, COLUMN_TYPE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User'
  AND COLUMN_NAME IN ('sessionVersion','ssoUsername');

SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME, NON_UNIQUE
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Review'
ORDER BY INDEX_NAME, SEQ_IN_INDEX;
```

- 若重复组大于零，暂停迁移。由运营与数据库维护者在受控环境判断保留/归档方案，保留原始审计与备份，处理后重算受影响教员的评分。**不自动删除历史评价**。
- 确认当前 migration history 与 Work 已部署的新迁移一致；若字段或唯一索引已存在，停止并生成与真实 schema 对齐的增量迁移。MySQL 5.7 DDL 不可事务回滚，因此将唯一索引和 User 增量字段分作两个迁移。失败后必须核实实际字段及索引状态，不能盲跑 resolve。
- 唯一索引约束对旧数据不删除、不改写。字段新增默认版本 0；切换代码后旧 JWT 没有版本字段，用户需重新登录一次。
- 本地 ADMIN 登录路径保留。SSO 优先用不可复用的 `SSO_ADMIN_SUBS`（逗号分隔，精确匹配）进行授权；未设置则沿用原 `SSO_ADMIN_USERNAMES`。**在切换到 sub 名单前确认有效的管理员 ID**，避免意外锁定。已登录的 SSO 管理员重新认证，保存用户名供实时检查；移除白名单后现有令牌立刻拒绝，登录时降为原有业务角色或要求选角色。用户名模式仍依赖上游身份系统防用户名复用。
- 本地密码重置与改密递增 sessionVersion；SSO 管理员在学桥后台发起重置后也撤销学桥令牌。若密码在独立 login 服务进行变更或注销，应由该服务提供可信撤销事件/会话状态查询，联动递增学桥 sessionVersion。当前仓库不含 login 服务，不能承诺跨服务所有撤销场景。
- 对于 SSO 远程密码重置，远程操作不能与本地 DB 事务原子提交。需在独立服务支持幂等重置与事件回传后补偿；遇到远程成功、本地写入异常时人工检查，不能自动重试远程重置。
- 重启需确认部署环境、HTTPS、`COOKIE_SECURE=1`、随机非示例 AUTH_SECRET，服务健康检查通过。回滚前防止恢复旧版本重新接受旧会话；若紧急回滚，需按既有密钥轮换与会话撤销流程处理。

## 2. 对象存储

- 前端直接上传使用短期签名（Content-Type + Content-Length），服务端返回全 UID、材料类别、大小及期限的 HMAC 凭证。最终提交验证对象元数据和文件签名，再将实际字节写入新的服务端专用最终对象名。预签名仍有效也不能修改最终对象。
- 原 COS 桶需私有读写，并确认签名 PUT、HEAD、范围 GET、PUT 最终对象权限及 CORS。真实浏览器/COS 签名兼容性须在非生产测试桶实测。10 MiB 是单材料上限，Next Server Action 22 MiB 总上限；nginx body 大小需相应匹配。
- 配置 COS 生命周期，只针对 `tutor-materials/staging-` 前缀（或实际配置的前缀）清理 1 日以上暂存对象；不得匹配已有认证材料。新旧最终材料均保留，正式清理过期/孤立最终文件需单独制定数据留存规则。类型魔数不是病毒扫描或内容真实性认证，仍须人工核验并安排独立恶意内容扫描；PDF 强制下载。
- 真实 COS、nginx、MySQL 数据迁移均未由本分支审查执行。已上传旧对象仍采用原数据库文件名，不需要自动迁移。

## 3. 状态与测试

所有撮合/关单/报名/评价、运营审核及站内通知使用同一串行化数据库事务；仅显式数据库写冲突重试。部署前在 MySQL 5.7 测试实例并发执行：
- 家长关闭 vs 接受，拒绝 vs 接受，教员撤回/复报 vs 撮合；
- 成单后结束 vs 取消、课时记录 vs 关单；
- 双击评价、重复评价、通知写失败、删除用户及评分重算；
- 管理员查看资料后教员重新上传，旧审核提交应拒绝；Admin 人工撮合只给所选教员成功通知；
- App 与网页所有对应入口均应通过同一个事务和权限判断。

本地开发验证（Node 20+；不得把测试配置指向生产）：

```sh
npm ci --ignore-scripts
npm exec -- prisma generate
npm run test:integrity
npm exec -- tsc --noEmit --incremental false
DATABASE_URL='mysql://fixture:fixture@127.0.0.1:1/fixture' AUTH_SECRET='local-fixture-only' NEXT_TELEMETRY_DISABLED=1 npm run build
```

最后一项使用故意不可连接的测试 DB URL，仅验证编译、路由和构建；实际运行验证需连接自建测试库。模拟测试加载真实 TS 函数并替换 DB/COS 依赖，不替代真实 MySQL 事务测试。生产代码、数据库和服务器不在本分支自动变更范围内。

## 4. 演示数据重置

`prisma/seed.mjs` 会清空已有数据且生成演示用户。只允许显式设置 `SEED_ALLOW_DEMO_RESET=1` 并提供明确的本地 `studybridge_test` 或 `studybridge_demo` 数据库 URL，且不得处于 `NODE_ENV=production`。严禁生产部署调用 `npm run setup` / seed。现有生产若仍保留文档所述演示账号，由运营单独核实是否禁用或移除。
