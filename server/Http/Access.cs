using Microsoft.EntityFrameworkCore;

namespace QBank.Server.Http;

/// <summary>角色、班级和学生记录的统一授权口径。</summary>
public static class Access
{
    public static bool IsAdmin(this Account account) => account.Role == "admin";
    public static bool IsTeacher(this Account account) => account.Role == "teacher";
    public static bool IsStudent(this Account account) => account.Role == "student";
    public static bool CanTeach(this Account account) => account.Role is "admin" or "teacher";
    public static bool CanManageAllStudents(this Account account) => account.Role == "admin";

    public static IResult? RequireTeacher(Account account) =>
        account.CanTeach() ? null : Api.Error(403, "FORBIDDEN", "该操作仅限教师或管理员");

    public static IResult? RequireAdmin(Account account) =>
        account.IsAdmin() ? null : Api.Error(403, "FORBIDDEN", "该操作仅限系统管理员");

    public static IResult? RequireAdminOrTeacher(Account account) => RequireTeacher(account);

    public static async Task<HashSet<string>> ManagedClassIdsAsync(QBankDbContext db, Account account)
    {
        if (account.IsAdmin())
        {
            return (await db.Classes.AsNoTracking().Select(c => c.Id).ToListAsync()).ToHashSet();
        }
        if (account.IsTeacher())
        {
            return (await db.Classes.AsNoTracking()
                .Where(c => c.TeacherId == account.Id).Select(c => c.Id).ToListAsync()).ToHashSet();
        }
        return [];
    }

    public static async Task<bool> CanAccessClassAsync(QBankDbContext db, Account account, string? classId)
    {
        if (account.IsAdmin()) return true;
        if (!account.IsTeacher() || string.IsNullOrWhiteSpace(classId)) return false;
        return await db.Classes.AnyAsync(c => c.Id == classId && c.TeacherId == account.Id);
    }

    public static async Task<bool> CanAccessStudentAsync(QBankDbContext db, Account account, string studentId)
    {
        if (account.IsAdmin()) return true;
        if (!account.IsTeacher()) return false;
        return await db.Accounts.AnyAsync(a => a.Id == studentId && a.Role == "student"
            && a.ClassId != null && db.Classes.Any(c => c.Id == a.ClassId && c.TeacherId == account.Id));
    }

    /// <summary>教师只能操作自己班上的学生记录；管理员不限；学生只能操作本人记录。</summary>
    public static async Task<bool> CanAccessRecordAsync(QBankDbContext db, Account account, RecordRow record)
    {
        if (account.IsAdmin()) return true;
        if (account.IsStudent()) return record.AccountId == account.Id;
        return await CanAccessStudentAsync(db, account, record.AccountId);
    }

    public static object Profile(Account account, ClassRoom? classroom = null) => new
    {
        accountId = account.Id,
        identifier = account.Identifier,
        role = account.Role,
        displayName = account.DisplayName,
        classId = account.ClassId,
        className = classroom?.Name ?? "",
        status = account.Status,
    };
}
