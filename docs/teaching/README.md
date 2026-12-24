# V2 教学端使用与维护

V2.X 是教学业务分支，保留 V1.X 的题目和作答基础能力，同时按师生身份授权。

## 角色与入口

| 角色 | 入口 | 权限 |
|---|---|---|
| 管理员 | 中心服务 /web/ | 总览、教师、班级、学生、教学题库、记录与系统审计；个人记录仍按所属账号 |
| 任课教师 | /web/ | 负责班级的学生和记录、成绩批改、教学题库，#/editor 高级编辑 |
| 学生 | Android | 学号登录、下载已发布并允许下载的教学试卷、离线作答、同步成绩与教师评语；不可调用教师写接口或跨班访问 |

## 首次使用

1. 按 [构建与测试](../06-构建与测试.md) 启动独立中心服务并以管理员登录。
2. 创建教师、班级（指定负责人）和学生账号。
3. 在题库工作台新建教学共享题库；旧私有题库只允许所有者明确确认按单库共享。同机构教师可协作编辑，学生只读已发布、允许下载的试卷。
4. 学生 Android 通过学号登录并下载题库，离线作答后联网补传；学习端名称同账号唯一，稳定 ID 记录归属。
5. 教师在作答记录筛选班级学生，逐题复核、确认并写评语；学生重新同步得到成绩。不得由学生旧队列覆盖已批改记录。

## 代码与数据

- 工作台： [frontend/src/features/teaching/](../../frontend/src/features/teaching/)；管理路由：[ManagementEndpoints.cs](../../src/QBank.Server/Endpoints/Teaching/ManagementEndpoints.cs)。
- 授权：[TeachingAccess.cs](../../src/QBank.Server.Core/Http/TeachingAccess.cs)、[TeachingAccessMiddleware.cs](../../src/QBank.Server/Http/TeachingAccessMiddleware.cs)。旧 /v1 与 role 别名遵循相同权限。
- 记录与成绩沿用 RecordEndpoints、GradingService 和 SyncPush。学生为记录所有者，老师为批改操作与审计主体。
- Android v30 兼容 V2 v21 / V1 v29，并隔离账号草稿、记录、队列、游标及复习；整库恢复不得覆盖其他学生数据。
- 上线前分别验证 SQLite/PostgreSQL 旧库及独立 MuMu/Edge 跨端演练。旧版 V2 的任务记录仅为历史，见 [教学合并记录](../../.trae/specs/v2-teacher-student/merge-v1.10.4.md)。

## 后续设计参考

[任课老师工作台](https://github.com/cyberdaddyleo/workstation-teacher)：作为课程、班级、作业、批改与学情信息架构的参考，当前没有引入其代码，也不表示这些额外模块已经上线。
