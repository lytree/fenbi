using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using QBank.Server.Data;
using QBank.Server.Data.Entities;
using QBank.Server.Domain;
using QBank.Server.Http;
using QBank.Server.Storage;

namespace QBank.Admin.Services;

/// <summary>
/// 导入后端：本地模式直接调用服务端领域方法，远程模式仍走 /v1 HTTP。
/// 两种实现返回同一组 DTO，<see cref="ViewModels.ImportViewModel"/> 不需要关心连接方式。
/// </summary>
public interface IImportGateway : IDisposable
{
    /// <summary>界面展示用：当前走的是本地直连还是 HTTP。</summary>
    string ModeText { get; }

    /// <summary>连接 / 校验身份；本地模式校验本地库里的管理员账号与口令。</summary>
    Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default);

    Task<ImportUploadResult?> UploadImportAsync(string filePath, CancellationToken ct = default);

    Task<JsonObject?> GetImportAsync(string importId, CancellationToken ct = default);

    Task<ImportCommitOutcome> CommitImportAsync(string importId, JsonObject payload, CancellationToken ct = default);

    Task<MediaUploadResult?> UploadMediaAsync(string filePath, CancellationToken ct = default);

    Task<string?> UploadBackupAsync(string filePath, string manifestJson, CancellationToken ct = default);
}

/// <summary>远程模式：保持原来的 /v1 HTTP 调用。</summary>
public sealed class HttpImportGateway(QBankApiClient api, AdminSettings settings) : IImportGateway
{
    public string ModeText => $"HTTP · {settings.BaseUrl}";

    public async Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default)
    {
        if (api.HasToken) return (true, null);
        var result = await api.LoginAsync(settings.BaseUrl, settings.AdminIdentifier, settings.AdminPassword);
        return (result.Ok, result.Error);
    }

    public Task<ImportUploadResult?> UploadImportAsync(string filePath, CancellationToken ct = default) =>
        api.UploadImportAsync(settings.BaseUrl, filePath, ct);

    public Task<JsonObject?> GetImportAsync(string importId, CancellationToken ct = default) =>
        api.GetImportAsync(settings.BaseUrl, importId, ct);

    public Task<ImportCommitOutcome> CommitImportAsync(string importId, JsonObject payload, CancellationToken ct = default) =>
        api.CommitImportAsync(settings.BaseUrl, importId, payload, ct);

    public Task<MediaUploadResult?> UploadMediaAsync(string filePath, CancellationToken ct = default) =>
        api.UploadMediaAsync(settings.BaseUrl, filePath, ct);

    public Task<string?> UploadBackupAsync(string filePath, string manifestJson, CancellationToken ct = default) =>
        api.UploadBackupAsync(settings.BaseUrl, filePath, manifestJson, ct);

    public void Dispose()
    {
        // HTTP 后端的资源都由 QBankApiClient 持有，这里不用释放。
    }
}

/// <summary>
/// 本地模式：直接调用 <see cref="ImportParser"/> / <see cref="ImportCommitService"/> /
/// <see cref="MediaStore"/>，写的是管理端正在托管的同一份 qbank.sqlite 与 media 目录。
/// </summary>
public sealed class DirectImportGateway : IImportGateway, IDisposable
{
    private const string DeviceId = "admin-desktop";

    private readonly AdminSettings _settings;
    private readonly ServerHost _host;
    private readonly SemaphoreSlim _initGate = new(1, 1);
    private bool _initialized;
    private string _accountId = "";

    public DirectImportGateway(AdminSettings settings, ServerHost host)
    {
        _settings = settings;
        _host = host;
    }

    public string ModeText => "本地直连 · 服务端方法";

    public async Task<(bool Ok, string? Error)> ConnectAsync(CancellationToken ct = default)
    {
        try
        {
            await using var db = await OpenDbAsync(ct);
            var (account, error) = await ResolveAccountAsync(db, ct);
            if (account is null) return (false, error);
            _accountId = account.Id;
            return (true, null);
        }
        catch (Exception ex)
        {
            return (false, "本地数据库不可用：" + ex.Message);
        }
    }

    public async Task<ImportUploadResult?> UploadImportAsync(string filePath, CancellationToken ct = default)
    {
        var bytes = await File.ReadAllBytesAsync(filePath, ct);
        var fileName = Path.GetFileName(filePath);

        await using var db = await OpenDbAsync(ct);
        var account = await RequireAccountAsync(db, ct);
        var now = Api.Now();
        var row = new ImportRow
        {
            ImportId = Guid.NewGuid().ToString(),
            AccountId = account.Id,
            DeviceId = DeviceId,
            FileName = fileName,
            Status = "parsing",
            CreatedAt = now,
            UpdatedAt = now,
        };

        try
        {
            var result = ImportParser.Parse(row.FileName, bytes);
            row.Status = "ready";
            row.CandidatesJson = JsonSerializer.Serialize(result.Candidates, Api.PushJson);
            row.IssuesJson = JsonSerializer.Serialize(result.Issues, Api.PushJson);
        }
        catch (InvalidOperationException ex)
        {
            // 解析器主动给出的用户可读提示（文件类型、表头、空内容）。
            row.Status = "failed";
            row.Error = ex.Message;
        }
        catch
        {
            row.Status = "failed";
            row.Error = "文件解析失败，请检查格式后重试";
        }

        db.Imports.Add(row);
        Audit.Write(db, account.Id, DeviceId, "imports.parse", "import", row.ImportId, row.Status, now);
        await db.SaveChangesAsync(ct);

        return new ImportUploadResult(row.ImportId, row.Status, row.FileName, row.Error);
    }

    public async Task<JsonObject?> GetImportAsync(string importId, CancellationToken ct = default)
    {
        await using var db = await OpenDbAsync(ct);
        var account = await RequireAccountAsync(db, ct);
        var row = await db.Imports.AsNoTracking()
            .FirstOrDefaultAsync(i => i.ImportId == importId && i.AccountId == account.Id, ct);
        if (row is null) return null;

        return new JsonObject
        {
            ["importId"] = row.ImportId,
            ["status"] = row.Status,
            ["fileName"] = row.FileName,
            ["error"] = row.Error.Length > 0 ? row.Error : null,
            ["createdAt"] = row.CreatedAt,
            ["updatedAt"] = row.UpdatedAt,
            ["candidates"] = JsonNode.Parse(row.CandidatesJson) ?? new JsonArray(),
            ["issues"] = JsonNode.Parse(row.IssuesJson) ?? new JsonArray(),
        };
    }

    public async Task<ImportCommitOutcome> CommitImportAsync(
        string importId, JsonObject payload, CancellationToken ct = default)
    {
        await using var db = await OpenDbAsync(ct);
        var account = await RequireAccountAsync(db, ct);
        var import = await db.Imports.FirstOrDefaultAsync(i =>
            i.ImportId == importId && i.AccountId == account.Id, ct);
        if (import is null)
            return new ImportCommitOutcome(false, "找不到这次导入任务", "", 0, 0, 0, 0, 0);

        var root = JsonSerializer.SerializeToElement(payload, Api.PushJson);
        var (results, error) = await ImportCommitService.CommitAsync(
            db, account, import, root, DeviceId, Api.Now(), ct);
        if (error is not null)
        {
            var message = error switch
            {
                "IMPORT_REVISION_CONFLICT" => "导入任务已更新，请重新上传后再试",
                "DUPLICATE_CHOICE_REQUIRED" => "存在重复题，需要先选择处理方式",
                _ => error,
            };
            var needsChoice = results?.Count(r => r.Action == "needs_choice") ?? 0;
            return new ImportCommitOutcome(false, message, import.TargetPaperGid, 0, 0, 0, 0, needsChoice);
        }

        var list = results ?? [];
        return new ImportCommitOutcome(
            true,
            "",
            import.TargetPaperGid,
            list.Count(r => r.Action == "created"),
            list.Count(r => r.Action == "updated"),
            list.Count(r => r.Action == "skipped"),
            list.Count(r => r.Action == "invalid"),
            list.Count(r => r.Action == "needs_choice"));
    }

    public async Task<MediaUploadResult?> UploadMediaAsync(string filePath, CancellationToken ct = default)
    {
        var bytes = await File.ReadAllBytesAsync(filePath, ct);
        var fileName = Path.GetFileName(filePath);
        var contentType = QBankApiClient.GuessContentType(filePath);
        var kind = Api.MediaKind(contentType, fileName)
            ?? throw new InvalidOperationException("只接受图片 / 音频 / 视频文件");

        await using var db = await OpenDbAsync(ct);
        var account = await RequireAccountAsync(db, ct);

        var store = new MediaStore(MediaDir);
        var id = Guid.NewGuid().ToString();
        var relative = Path.Combine(id[..2], id + Api.SafeExtension(fileName, contentType));
        var full = store.Resolve(relative);
        Directory.CreateDirectory(Path.GetDirectoryName(full)!);
        await File.WriteAllBytesAsync(full, bytes, ct);

        var media = new MediaFile
        {
            Id = id,
            AccountId = account.Id,
            Name = fileName,
            ContentType = contentType,
            Kind = kind,
            Bytes = bytes.Length,
            Sha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(),
            StoragePath = relative,
            CreatedAt = Api.Now(),
        };
        db.MediaFiles.Add(media);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch
        {
            try { File.Delete(full); } catch { /* 清理失败不影响异常上抛 */ }
            throw;
        }

        return new MediaUploadResult(media.Id, $"/v1/files/{media.Id}", media.Name);
    }

    public async Task<string?> UploadBackupAsync(
        string filePath, string manifestJson, CancellationToken ct = default)
    {
        var bytes = await File.ReadAllBytesAsync(filePath, ct);

        await using var db = await OpenDbAsync(ct);
        var account = await RequireAccountAsync(db, ct);
        var id = Guid.NewGuid().ToString();
        db.SnapshotFiles.Add(new SnapshotFile
        {
            Id = id,
            AccountId = account.Id,
            DeviceId = DeviceId,
            ManifestJson = string.IsNullOrWhiteSpace(manifestJson) ? "{}" : manifestJson,
            Bytes = bytes.Length,
            Sha256 = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(),
            Data = bytes,
            CreatedAt = Api.Now(),
        });
        await db.SaveChangesAsync(ct);
        return id;
    }

    public void Dispose() => _initGate.Dispose();

    // ---------------------------------------------------------------- 本地库

    private string DbPath => _host.ResolveDbPath();

    private string MediaDir
    {
        get
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(DbPath)) ?? AppContext.BaseDirectory;
            return Path.Combine(dir, "media");
        }
    }

    private QBankDbContext CreateDb()
    {
        var connectionString = new SqliteConnectionStringBuilder { DataSource = DbPath }.ToString();
        var options = new DbContextOptionsBuilder<QBankDbContext>().UseSqlite(connectionString).Options;
        return new QBankDbContext(options);
    }

    private async Task<QBankDbContext> OpenDbAsync(CancellationToken ct)
    {
        var db = CreateDb();
        try
        {
            await EnsureInitializedAsync(db, ct);
            return db;
        }
        catch
        {
            await db.DisposeAsync();
            throw;
        }
    }

    /// <summary>
    /// 服务端可能还没启动过：第一次直连时自己把库与增量表补齐。
    /// 已存在的库只补缺失表 / 列，不重跑回填，避免和正在运行的服务端抢写。
    /// </summary>
    private async Task EnsureInitializedAsync(QBankDbContext db, CancellationToken ct)
    {
        if (_initialized) return;

        await _initGate.WaitAsync(ct);
        try
        {
            if (_initialized) return;

            var dbPath = DbPath;
            var existed = File.Exists(dbPath);
            var dir = Path.GetDirectoryName(Path.GetFullPath(dbPath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            db.Database.EnsureCreated();
            db.EnsureExtraSchema();
            db.EnsureRecordSessionColumns();
            if (!existed)
            {
                db.EnsurePaperMetadataColumns();
                await db.Database.ExecuteSqlRawAsync("PRAGMA journal_mode = WAL;", ct);
            }

            _initialized = true;
        }
        finally
        {
            _initGate.Release();
        }
    }

    private async Task<(Account? Account, string? Error)> ResolveAccountAsync(
        QBankDbContext db, CancellationToken ct)
    {
        var identifier = string.IsNullOrWhiteSpace(_settings.AdminIdentifier)
            ? "admin"
            : _settings.AdminIdentifier.Trim();
        var account = await db.Accounts.FirstOrDefaultAsync(a => a.Identifier == identifier, ct);
        if (account is null)
        {
            if (await db.Accounts.AnyAsync(ct))
                return (null, $"本地库里没有账号「{identifier}」，请在设置里改成正确的管理员账号");

            if (_settings.AdminPassword.Length == 0)
                return (null, "本地库还没有管理员账号：请先启动一次服务端完成初始化，或在设置里填写管理员口令");

            // 服务端还没来得及建号时，本地直连自己建一个，口令与设置一致。
            account = await Accounts.CreateAsync(db, identifier, _settings.AdminPassword, Api.Now());
            return (account, null);
        }

        if (_settings.AdminPassword.Length == 0)
            return (null, "本地直连需要管理员口令：请在设置里填写密码");
        if (!Accounts.VerifyPassword(account.PasswordHash, _settings.AdminPassword))
            return (null, "管理员口令不正确，请在设置里更正（以网页改过的密码为准）");

        return (account, null);
    }

    private async Task<Account> RequireAccountAsync(QBankDbContext db, CancellationToken ct)
    {
        if (_accountId.Length > 0)
        {
            var cached = await db.Accounts.FirstOrDefaultAsync(a => a.Id == _accountId, ct);
            if (cached is not null) return cached;
        }

        var (account, error) = await ResolveAccountAsync(db, ct);
        if (account is null) throw new InvalidOperationException(error ?? "未登录");
        _accountId = account.Id;
        return account;
    }
}

/// <summary>按当前连接模式创建导入后端：本地直连 / 远程 HTTP。</summary>
public sealed class ImportGatewayFactory(QBankApiClient api, AdminSettings settings, ServerHost host)
{
    public IImportGateway Create() => settings.IsLocal
        ? new DirectImportGateway(settings, host)
        : new HttpImportGateway(api, settings);
}
