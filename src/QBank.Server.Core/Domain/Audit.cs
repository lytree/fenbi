namespace QBank.Server.Domain;

/// <summary>审计：只记操作元数据（谁、做了什么、结果），不记作答正文与密钥。</summary>
public static class Audit
{
    public static AuditLogRow Write(QBankDbContext db, string accountId, string deviceId, string action,
        string entity, string gid, string result, long now, string detailJson = "")
    {
        var row = new AuditLogRow
        {
            AccountId = accountId,
            DeviceId = deviceId ?? "",
            Action = action,
            Entity = entity ?? "",
            Gid = gid ?? "",
            Result = result ?? "",
            DetailJson = detailJson ?? "",
            CreatedAt = now,
        };
        db.AuditLogs.Add(row);
        return row;
    }
}
