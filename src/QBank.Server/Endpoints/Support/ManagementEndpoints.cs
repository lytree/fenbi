using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Endpoints.Support;

/// <summary>管理员与班主任的教师、班级、学生管理。</summary>
public static class ManagementEndpoints
{
    public static IEndpointRouteBuilder MapManagementEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/v1/admin/overview", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可查看全站概况");
            var studentIds = await db.Accounts.Where(a => a.Role == "student").Select(a => a.Id).ToListAsync();
            var pending = studentIds.Count == 0 ? 0 : await db.Records.CountAsync(r =>
                studentIds.Contains(r.AccountId)
                && (r.GradingStatus == "pending" || db.RecordAnswers.Any(a => a.RecordGid == r.Gid && a.PendingReview == 1)));
            return Results.Json(new
            {
                teachers = await db.Accounts.CountAsync(a => a.Role == "teacher" && a.Status == "active"),
                students = studentIds.Count,
                classes = await db.Classes.CountAsync(c => c.Status == "active"),
                papers = await db.Papers.CountAsync(p => p.Disabled == 0),
                pendingReviews = pending,
            });
        });

        app.MapGet("/v1/admin/teachers", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可管理教师");
            var teachers = await db.Accounts.AsNoTracking().Where(a => a.Role == "teacher")
                .OrderBy(a => a.DisplayName).Select(a => new
                {
                    accountId = a.Id,
                    identifier = a.Identifier,
                    displayName = a.DisplayName,
                    status = a.Status,
                    createdAt = a.CreatedAt,
                    classCount = db.Classes.Count(c => c.TeacherId == a.Id),
                }).ToListAsync();
            return Results.Json(new { teachers });
        });

        app.MapPost("/v1/admin/teachers", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可创建教师");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var identifier = Api.Text(body.Value, "identifier").Trim();
            var displayName = Api.Text(body.Value, "displayName").Trim();
            var password = Api.Text(body.Value, "password");
            if (identifier.Length == 0) return Api.Error(400, "BAD_REQUEST", "教师账号不能为空");
            if (password.Length < 8) return Api.Error(400, "WEAK_PASSWORD", "初始密码至少需要 8 位");
            if (await db.Accounts.AnyAsync(a => a.Identifier == identifier))
                return Api.Error(409, "IDENTIFIER_EXISTS", "该账号已存在");
            var now = Api.Now();
            var teacher = await Accounts.CreateAsync(db, identifier, password, now, "teacher", displayName);
            Audit.Write(db, account.Id, Device(request), "teacher.create", "account", teacher.Id, "success", now);
            await db.SaveChangesAsync();
            return Results.Json(TeacherDto(teacher, 0), statusCode: 201);
        });

        app.MapPut("/v1/admin/teachers/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可修改教师");
            var teacher = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id && a.Role == "teacher");
            if (teacher is null) return Api.Error(404, "NOT_FOUND", "找不到教师");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var now = Api.Now();
            if (body.Value.TryGetProperty("displayName", out _))
            {
                var name = Api.Text(body.Value, "displayName").Trim();
                if (name.Length > 0) teacher.DisplayName = name;
            }
            if (body.Value.TryGetProperty("status", out _))
            {
                var status = Api.Text(body.Value, "status");
                if (status is not ("active" or "disabled")) return Api.Error(400, "BAD_REQUEST", "状态不合法");
                teacher.Status = status;
                if (status == "disabled") await RevokeTokens(db, teacher.Id);
            }
            teacher.UpdatedAt = now;
            Audit.Write(db, account.Id, Device(request), "teacher.update", "account", teacher.Id, "success", now);
            await db.SaveChangesAsync();
            return Results.Json(TeacherDto(teacher, await db.Classes.CountAsync(c => c.TeacherId == teacher.Id)));
        });

        app.MapPost("/v1/admin/teachers/{id}/reset-password", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可重置教师密码");
            var teacher = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id && a.Role == "teacher");
            if (teacher is null) return Api.Error(404, "NOT_FOUND", "找不到教师");
            return await ResetPassword(request, db, account, teacher, "teacher.reset_password");
        });

        app.MapGet("/v1/classes", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var query = db.Classes.AsNoTracking();
            if (account.IsTeacher()) query = query.Where(c => c.TeacherId == account.Id);
            else if (account.IsStudent()) query = query.Where(c => c.Id == account.ClassId);
            else if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "无权查看班级");
            var classes = await query.OrderByDescending(c => c.CreatedAt).ToListAsync();
            var teacherIds = classes.Select(c => c.TeacherId).Distinct().ToList();
            var teachers = await db.Accounts.AsNoTracking().Where(a => teacherIds.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id, a => a.DisplayName);
            var result = classes.Select(c => new
            {
                id = c.Id,
                name = c.Name,
                teacherId = c.TeacherId,
                teacherName = teachers.GetValueOrDefault(c.TeacherId, ""),
                status = c.Status,
                studentCount = db.Accounts.Count(a => a.Role == "student" && a.ClassId == c.Id && a.Status == "active"),
                createdAt = c.CreatedAt,
                updatedAt = c.UpdatedAt,
            }).ToList();
            return Results.Json(new { classes = result });
        });

        app.MapPost("/v1/classes", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可创建班级");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var name = Api.Text(body.Value, "name").Trim();
            var teacherId = Api.Text(body.Value, "teacherId").Trim();
            if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "班级名称不能为空");
            if (!await db.Accounts.AnyAsync(a => a.Id == teacherId && a.Role == "teacher" && a.Status == "active"))
                return Api.Error(400, "INVALID_TEACHER", "请选择有效的负责教师");
            var now = Api.Now();
            var classroom = new ClassRoom
            {
                Id = Guid.NewGuid().ToString(), Name = name, TeacherId = teacherId,
                Status = "active", CreatedAt = now, UpdatedAt = now,
            };
            db.Classes.Add(classroom);
            Audit.Write(db, account.Id, Device(request), "class.create", "class", classroom.Id, "success", now);
            await db.SaveChangesAsync();
            return Results.Json(await ClassDto(db, classroom), statusCode: 201);
        });

        app.MapPut("/v1/classes/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.IsAdmin()) return Api.Error(403, "FORBIDDEN", "仅管理员可修改班级");
            var classroom = await db.Classes.FirstOrDefaultAsync(c => c.Id == id);
            if (classroom is null) return Api.Error(404, "NOT_FOUND", "找不到班级");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            if (body.Value.TryGetProperty("name", out _))
            {
                var name = Api.Text(body.Value, "name").Trim();
                if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "班级名称不能为空");
                classroom.Name = name;
            }
            if (body.Value.TryGetProperty("teacherId", out _))
            {
                var teacherId = Api.Text(body.Value, "teacherId").Trim();
                if (!await db.Accounts.AnyAsync(a => a.Id == teacherId && a.Role == "teacher" && a.Status == "active"))
                    return Api.Error(400, "INVALID_TEACHER", "请选择有效的负责教师");
                classroom.TeacherId = teacherId;
            }
            if (body.Value.TryGetProperty("status", out _))
            {
                var status = Api.Text(body.Value, "status");
                if (status is not ("active" or "archived")) return Api.Error(400, "BAD_REQUEST", "状态不合法");
                classroom.Status = status;
            }
            classroom.UpdatedAt = Api.Now();
            Audit.Write(db, account.Id, Device(request), "class.update", "class", classroom.Id, "success", Api.Now());
            await db.SaveChangesAsync();
            return Results.Json(await ClassDto(db, classroom));
        });

        app.MapGet("/v1/students", async (HttpRequest request, QBankDbContext db, string? classId, string? query) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "仅教师或管理员可查看学生名单");
            var managed = await Access.ManagedClassIdsAsync(db, account);
            var students = db.Accounts.AsNoTracking().Where(a => a.Role == "student");
            if (!account.IsAdmin()) students = students.Where(a => a.ClassId != null && managed.Contains(a.ClassId));
            if (!string.IsNullOrWhiteSpace(classId))
            {
                if (!await Access.CanAccessClassAsync(db, account, classId))
                    return Api.Error(403, "FORBIDDEN", "无权查看这个班级");
                students = students.Where(a => a.ClassId == classId);
            }
            if (!string.IsNullOrWhiteSpace(query))
            {
                var q = query.Trim();
                students = students.Where(a => a.Identifier.Contains(q) || a.DisplayName.Contains(q));
            }
            var rows = await students.OrderBy(a => a.Identifier).ToListAsync();
            var classIds = rows.Select(a => a.ClassId).Where(x => x != null).Cast<string>().Distinct().ToList();
            var names = await db.Classes.AsNoTracking().Where(c => classIds.Contains(c.Id))
                .ToDictionaryAsync(c => c.Id, c => c.Name);
            return Results.Json(new
            {
                students = rows.Select(a => StudentDto(a, names.GetValueOrDefault(a.ClassId ?? "", ""))),
            });
        });

        app.MapPost("/v1/students", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "仅教师或管理员可创建学生");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var studentNo = Api.Text(body.Value, "studentNo", Api.Text(body.Value, "identifier")).Trim();
            var name = Api.Text(body.Value, "name", Api.Text(body.Value, "displayName")).Trim();
            var password = Api.Text(body.Value, "password");
            var classId = Api.Text(body.Value, "classId").Trim();
            if (!await Access.CanAccessClassAsync(db, account, classId))
                return Api.Error(403, "FORBIDDEN", "无权在这个班级添加学生");
            if (studentNo.Length == 0 || name.Length == 0)
                return Api.Error(400, "BAD_REQUEST", "学号和姓名不能为空");
            if (password.Length < 8) return Api.Error(400, "WEAK_PASSWORD", "初始密码至少需要 8 位");
            if (await db.Accounts.AnyAsync(a => a.Identifier == studentNo))
                return Api.Error(409, "IDENTIFIER_EXISTS", "学号已存在");
            var now = Api.Now();
            var student = await Accounts.CreateAsync(db, studentNo, password, now, "student", name, classId);
            Audit.Write(db, account.Id, Device(request), "student.create", "account", student.Id, "success", now);
            await db.SaveChangesAsync();
            var className = await db.Classes.Where(c => c.Id == classId).Select(c => c.Name).FirstAsync();
            return Results.Json(StudentDto(student, className), statusCode: 201);
        });

        app.MapPost("/v1/students/batch", async (HttpRequest request, QBankDbContext db) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            if (!account.CanTeach()) return Api.Error(403, "FORBIDDEN", "仅教师或管理员可导入学生");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var classId = Api.Text(body.Value, "classId").Trim();
            var password = Api.Text(body.Value, "password");
            var text = Api.Text(body.Value, "text");
            if (!await Access.CanAccessClassAsync(db, account, classId))
                return Api.Error(403, "FORBIDDEN", "无权在这个班级添加学生");
            if (password.Length < 8) return Api.Error(400, "WEAK_PASSWORD", "初始密码至少需要 8 位");
            var className = await db.Classes.Where(c => c.Id == classId).Select(c => c.Name).FirstAsync();
            var result = new List<object>();
            var created = 0;
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var lineNo = 0;
            foreach (var raw in text.Replace("\r\n", "\n").Split('\n'))
            {
                lineNo++;
                if (string.IsNullOrWhiteSpace(raw)) continue;
                var parts = raw.Split([',', '，', '\t'], 2);
                var no = parts[0].Trim();
                var name = parts.Length > 1 ? parts[1].Trim() : "";
                if (no == "学号" || no.Equals("studentNo", StringComparison.OrdinalIgnoreCase)) continue;
                string? error = null;
                if (no.Length == 0 || name.Length == 0) error = "需要“学号,姓名”";
                else if (!seen.Add(no)) error = "本次导入中学号重复";
                else if (await db.Accounts.AnyAsync(a => a.Identifier == no)) error = "学号已存在";
                if (error is not null)
                {
                    result.Add(new { line = lineNo, studentNo = no, name, ok = false, error });
                    continue;
                }
                var now = Api.Now();
                var student = await Accounts.CreateAsync(db, no, password, now, "student", name, classId);
                Audit.Write(db, account.Id, Device(request), "student.batch_create", "account", student.Id, "success", now);
                await db.SaveChangesAsync();
                created++;
                result.Add(new { line = lineNo, studentNo = no, name, ok = true, error = "" });
            }
            return Results.Json(new { createdCount = created, items = result });
        });

        app.MapPut("/v1/students/{id}", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var student = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id && a.Role == "student");
            if (student is null) return Api.Error(404, "NOT_FOUND", "找不到学生");
            if (!await Access.CanAccessStudentAsync(db, account, id))
                return Api.Error(403, "FORBIDDEN", "无权管理这个学生");
            var body = await Api.ReadJson(request, Api.MaxJsonBytes);
            if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
            var now = Api.Now();
            if (body.Value.TryGetProperty("name", out _))
            {
                var name = Api.Text(body.Value, "name").Trim();
                if (name.Length == 0) return Api.Error(400, "BAD_REQUEST", "姓名不能为空");
                student.DisplayName = name;
            }
            if (body.Value.TryGetProperty("classId", out _))
            {
                var classId = Api.Text(body.Value, "classId").Trim();
                if (!await Access.CanAccessClassAsync(db, account, classId))
                    return Api.Error(403, "FORBIDDEN", "不能调入非本人负责的班级");
                student.ClassId = classId;
            }
            if (body.Value.TryGetProperty("status", out _))
            {
                var status = Api.Text(body.Value, "status");
                if (status is not ("active" or "disabled")) return Api.Error(400, "BAD_REQUEST", "状态不合法");
                student.Status = status;
                if (status == "disabled") await RevokeTokens(db, student.Id);
            }
            student.UpdatedAt = now;
            Audit.Write(db, account.Id, Device(request), "student.update", "account", student.Id, "success", now);
            await db.SaveChangesAsync();
            var className = student.ClassId == null ? "" : await db.Classes.Where(c => c.Id == student.ClassId)
                .Select(c => c.Name).FirstOrDefaultAsync() ?? "";
            return Results.Json(StudentDto(student, className));
        });

        app.MapPost("/v1/students/{id}/reset-password", async (HttpRequest request, QBankDbContext db, string id) =>
        {
            var account = await Api.Auth(request, db, Api.Now());
            if (account is null) return Api.Unauthorized();
            var student = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id && a.Role == "student");
            if (student is null) return Api.Error(404, "NOT_FOUND", "找不到学生");
            if (!await Access.CanAccessStudentAsync(db, account, id))
                return Api.Error(403, "FORBIDDEN", "无权重置这个学生的密码");
            return await ResetPassword(request, db, account, student, "student.reset_password");
        });

        return app;
    }

    private static string Device(HttpRequest request) => request.Headers["x-qbank-device"].ToString();

    private static object TeacherDto(Account a, int classCount) => new
    {
        accountId = a.Id, identifier = a.Identifier, displayName = a.DisplayName,
        status = a.Status, createdAt = a.CreatedAt, classCount,
    };

    private static object StudentDto(Account a, string className) => new
    {
        accountId = a.Id, studentNo = a.Identifier, name = a.DisplayName,
        classId = a.ClassId, className, status = a.Status, createdAt = a.CreatedAt,
    };

    private static async Task<object> ClassDto(QBankDbContext db, ClassRoom c) => new
    {
        id = c.Id,
        name = c.Name,
        teacherId = c.TeacherId,
        teacherName = await db.Accounts.Where(a => a.Id == c.TeacherId).Select(a => a.DisplayName).FirstOrDefaultAsync() ?? "",
        status = c.Status,
        studentCount = await db.Accounts.CountAsync(a => a.Role == "student" && a.ClassId == c.Id && a.Status == "active"),
        createdAt = c.CreatedAt,
    };

    private static async Task<IResult> ResetPassword(HttpRequest request, QBankDbContext db, Account actor,
        Account target, string action)
    {
        var body = await Api.ReadJson(request, Api.MaxJsonBytes);
        if (body is null) return Api.Error(400, "BAD_JSON", "请求不是合法 JSON");
        var password = Api.Text(body.Value, "newPassword", Api.Text(body.Value, "password"));
        if (password.Length < 8) return Api.Error(400, "WEAK_PASSWORD", "新密码至少需要 8 位");
        var now = Api.Now();
        target.PasswordHash = Accounts.HashPassword(password);
        target.PasswordChangedAt = now;
        target.UpdatedAt = now;
        await RevokeTokens(db, target.Id);
        Audit.Write(db, actor.Id, Device(request), action, "account", target.Id, "success", now);
        await db.SaveChangesAsync();
        return Results.Json(new { ok = true });
    }

    private static async Task RevokeTokens(QBankDbContext db, string accountId) =>
        await db.Tokens.Where(t => t.AccountId == accountId).ExecuteDeleteAsync();
}
