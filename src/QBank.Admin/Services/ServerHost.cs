using System.Diagnostics;
using System.Reflection;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace QBank.Admin.Services;

/// <summary>服务端状态。</summary>
public enum ServerStatus
{
    Stopped,
    Starting,
    Running,
    Stopping,
}

/// <summary>需要提示给用户的事件（标题 / 正文 / 是否错误）。</summary>
public sealed record HostNotice(string Title, string Body, bool IsError);

/// <summary>
/// QBank.Server 子进程守护：
/// <list type="bullet">
/// <item>启动 / 停止 / 重启服务端进程，stdout/stderr 全量接进 <see cref="LogBus"/>；</item>
/// <item>用 <c>GET /healthz</c> 探活并跟踪运行时长；</item>
/// <item>非本端主动停止的退出，按指数退避自动重启，连续失败到上限后放弃并提示；</item>
/// <item>从服务端输出里捞首次建号打印的初始密码，存进设置供概览页展示 / 复制。</item>
/// </list>
///
/// <para>
/// 启动参数全部走环境变量：<c>ASPNETCORE_URLS</c>（监听地址）、<c>QBANK_DB</c>（数据库路径）、
/// <c>QBANK_ADMIN_ID</c> / <c>QBANK_ADMIN_PASSWORD</c>（首次引导建号）。服务端只认这几个，
/// 不打补丁也不需要它配合改代码。
/// </para>
/// </summary>
public sealed class ServerHost : IDisposable
{
    /// <summary>连续自动重启次数上限，超过即放弃（避免无限崩溃循环）。</summary>
    public const int MaxRestartAttempts = 5;

    /// <summary>编译期由 QBank.Admin.csproj 注入的 Server 输出程序集路径。</summary>
    private const string ServerPathMetadataKey = "QBankServerPath";

    /// <summary>编译期注入的 CLI（QBank.Cli）输出程序集路径。</summary>
    private const string CliPathMetadataKey = "QBankCliPath";

    /// <summary>环境变量覆盖核心路径，便于把管理端指向任意构建产物调试。</summary>
    private const string ServerPathEnvVar = "QBANK_SERVER_EXE";

    /// <summary>环境变量覆盖 CLI 路径。</summary>
    private const string CliPathEnvVar = "QBANK_CLI_EXE";

    /// <summary>服务端建号时打印的初始密码行，例：<c>[qbank] 初始密码：Ab3d...（仅本次打印…）</c>。</summary>
    private static readonly Regex BootstrapPasswordPattern =
        new(@"初始密码：\s*(?<pwd>[^\s（(]+)", RegexOptions.Compiled);

    private readonly LogBus _log;
    private readonly AdminSettings _settings;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private readonly SemaphoreSlim _gate = new(1, 1);

    private Process? _process;
    private DateTimeOffset? _startedAt;
    private ServerStatus _status = ServerStatus.Stopped;

    /// <summary>本次退出是否由本端主动触发（用户停止 / 就绪超时放弃 / 退出程序）。</summary>
    private volatile bool _expectExit;

    /// <summary>用户显式要求保持停止（或程序正在退出），用于取消排队中的自动重启。</summary>
    private volatile bool _restartCancelled;

    private volatile bool _disposed;
    private int _restartAttempts;

    public ServerHost(AdminSettings settings, LogBus log)
    {
        _settings = settings;
        _log = log;
    }

    public event Action<ServerStatus>? StatusChanged;

    public event Action<HostNotice>? Notice;

    /// <summary>从服务端输出里捞到了初始密码（已写入设置）。</summary>
    public event Action<string>? BootstrapPasswordFound;

    public ServerStatus Status
    {
        get => _status;
        private set
        {
            if (_status == value) return;
            _status = value;
            StatusChanged?.Invoke(value);
        }
    }

    public string BaseUrl => _settings.BaseUrl;

    /// <summary>服务端进程（供概览页取 CPU / 内存这类指标用）；未运行或已退出为 null。</summary>
    public Process? CurrentProcess => _process is { HasExited: false } p ? p : null;

    public DateTimeOffset? StartedAt => _startedAt;

    public int RestartAttempts => _restartAttempts;

    /// <summary>能不能点「启动」：本地模式、当前确实停着、且找得到核心。</summary>
    public bool CanStart => _settings.IsLocal && Status == ServerStatus.Stopped && ResolveServerPath() is not null;

    public string? UptimeText
    {
        get
        {
            if (Status != ServerStatus.Running || _startedAt is null) return null;
            var t = DateTimeOffset.Now - _startedAt.Value;
            var clock = $"{(int)t.TotalHours:00}:{t.Minutes:00}:{t.Seconds:00}";
            return t.Days > 0 ? $"{t.Days} 天 {clock}" : clock;
        }
    }

    // ================================================================ 路径解析

    /// <summary>
    /// 解析服务端可执行文件，优先级：
    /// <list type="number">
    /// <item>设置里显式指定的 <see cref="AdminSettings.ServerExePath"/></item>
    /// <item><c>QBANK_SERVER_EXE</c> 环境变量（调试 / 指向别的副本）</item>
    /// <item>管理端 exe 同级（发布形态）及其 <c>app/</c> / <c>server/</c> 子目录 —— 对应
    ///       <c>qbank-server-&lt;版本&gt;-&lt;平台&gt;</c> 包里 <c>app/</c> 的布局</item>
    /// <item>编译期注入的 Server 输出路径（开发态首选，无需猜 TFM 目录）</item>
    /// <item>扫描 <c>src/QBank.Server/bin/&lt;Config&gt;/&lt;tfm&gt;/</c> 兜底</item>
    /// </list>
    /// 发布产物优先于编译期注入：否则在开发机上运行发布包时，会拉起注入的 Debug 目录，
    /// 而不是包里配套的那一份。
    /// </summary>
    public string? ResolveServerPath()
    {
        var configured = _settings.ServerExePath;
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(configured))
            return Path.GetFullPath(configured);

        var fromEnv = Environment.GetEnvironmentVariable(ServerPathEnvVar);
        if (!string.IsNullOrWhiteSpace(fromEnv) && File.Exists(fromEnv))
            return Path.GetFullPath(fromEnv);

        var baseDir = AppContext.BaseDirectory;
        foreach (var candidate in new[]
                 {
                     Path.Combine(baseDir, "QBank.Server.exe"),
                     Path.Combine(baseDir, "QBank.Server.dll"),
                     Path.Combine(baseDir, "app", "QBank.Server.exe"),
                     Path.Combine(baseDir, "app", "QBank.Server.dll"),
                     Path.Combine(baseDir, "server", "QBank.Server.exe"),
                     Path.Combine(baseDir, "server", "QBank.Server.dll"),
                 })
        {
            if (File.Exists(candidate)) return Path.GetFullPath(candidate);
        }

        var injected = ToLaunchablePath(CompileTimeServerPath());
        if (injected is not null) return injected;

        return ProbeProjectOutput("QBank.Server");
    }

    /// <summary>
    /// 解析导入命令行（<c>QBank.Cli</c>）。它和服务端一起发布，通常就躺在同一目录：
    /// 先看管理端目录（发布形态）、再看服务端所在目录（开发态两者在不同 bin 下），
    /// 最后用编译期注入的路径兜底。
    /// </summary>
    public string? ResolveCliPath()
    {
        var fromEnv = Environment.GetEnvironmentVariable(CliPathEnvVar);
        if (!string.IsNullOrWhiteSpace(fromEnv) && File.Exists(fromEnv))
            return Path.GetFullPath(fromEnv);

        var baseDir = AppContext.BaseDirectory;
        var candidates = new List<string>();
        foreach (var sub in new[] { "", "app", "server" })
        {
            var dir = sub.Length == 0 ? baseDir : Path.Combine(baseDir, sub);
            candidates.Add(Path.Combine(dir, "QBank.Cli.exe"));
            candidates.Add(Path.Combine(dir, "QBank.Cli.dll"));
        }

        // 服务端在哪，CLI 基本就在哪（发布包里三个 exe 并排）
        var server = ResolveServerPath();
        if (server is not null)
        {
            var dir = Path.GetDirectoryName(server);
            if (dir is not null)
            {
                candidates.Add(Path.Combine(dir, "QBank.Cli.exe"));
                candidates.Add(Path.Combine(dir, "QBank.Cli.dll"));
            }
        }

        foreach (var candidate in candidates)
        {
            if (File.Exists(candidate)) return Path.GetFullPath(candidate);
        }

        var injected = ToLaunchablePath(CompileTimeCliPath());
        if (injected is not null) return injected;

        return ProbeProjectOutput("QBank.Cli");
    }

    /// <summary>读编译期注入的 CLI 程序集路径；未注入时返回 null。</summary>
    private static string? CompileTimeCliPath()
    {
        var value = typeof(ServerHost).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == CliPathMetadataKey)?.Value;
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    /// <summary>读编译期注入的 Server 程序集路径；未注入（旧构建产物）时返回 null。</summary>
    private static string? CompileTimeServerPath()
    {
        var value = typeof(ServerHost).Assembly
            .GetCustomAttributes<AssemblyMetadataAttribute>()
            .FirstOrDefault(a => a.Key == ServerPathMetadataKey)?.Value;
        return string.IsNullOrWhiteSpace(value) ? null : value;
    }

    /// <summary>
    /// 把程序集路径（…/QBank.Server.dll）转成可直接启动的形式：优先同目录的 apphost
    /// （Windows 下 <c>.exe</c>、类 Unix 下裸文件名）；没有 apphost 就退回托管 dll，
    /// 由 <see cref="StartAsync"/> 用 <c>dotnet</c> 启动。
    /// </summary>
    private static string? ToLaunchablePath(string? assemblyPath)
    {
        if (string.IsNullOrWhiteSpace(assemblyPath)) return null;

        string full;
        try { full = Path.GetFullPath(assemblyPath); }
        catch { return null; }

        var dir = Path.GetDirectoryName(full);
        if (dir is null || !Directory.Exists(dir)) return null;

        var name = Path.GetFileNameWithoutExtension(full);
        foreach (var apphost in new[] { Path.Combine(dir, name + ".exe"), Path.Combine(dir, name) })
        {
            if (File.Exists(apphost)) return apphost;
        }

        return File.Exists(full) ? full : null;
    }

    /// <summary>
    /// 兜底探测：在 <c>src/&lt;项目名&gt;/bin/&lt;Configuration&gt;/&lt;tfm&gt;/</c> 下找产物。
    /// TFM 从目录结构读出来而不是写死，改 TargetFramework 后不用同步维护。
    /// 只对源码树内的开发态布局有效，发布形态下这些目录不存在，直接返回 null。
    /// </summary>
    private static string? ProbeProjectOutput(string projectName)
    {
        // AppContext.BaseDirectory = <repo>/src/QBank.Admin/bin/<Config>/<tfm>/
        var baseDir = AppContext.BaseDirectory;
        var configuration = Path.GetFileName(Path.GetFullPath(Path.Combine(baseDir, "..")));
        var repoRoot = Path.GetFullPath(Path.Combine(baseDir, "..", "..", "..", "..", ".."));
        var projectBin = Path.Combine(repoRoot, "src", projectName, "bin");
        if (!Directory.Exists(projectBin)) return null;

        var configs = new List<string>();
        if (!string.IsNullOrWhiteSpace(configuration)) configs.Add(configuration);
        configs.AddRange(Directory.EnumerateDirectories(projectBin)
            .Select(Path.GetFileName)
            .Where(n => !string.IsNullOrWhiteSpace(n) && !configs.Contains(n, StringComparer.OrdinalIgnoreCase))
            .Select(n => n!));

        foreach (var config in configs)
        {
            var configRoot = Path.Combine(projectBin, config);
            if (!Directory.Exists(configRoot)) continue;

            foreach (var tfmDir in Directory.EnumerateDirectories(configRoot))
            {
                foreach (var probe in new[]
                         {
                             Path.Combine(tfmDir, projectName + ".exe"),
                             Path.Combine(tfmDir, projectName + ".dll"),
                         })
                {
                    if (File.Exists(probe)) return probe;
                }
            }
        }
        return null;
    }

    /// <summary>
    /// 数据目录：数据库与图片都落在这里。默认管理端 exe 同级的 <c>data/</c>，
    /// 与服务端包「解压后同级 data/」的习惯一致；改了数据目录要重启服务端。
    /// </summary>
    public string ResolveDataDir()
    {
        var dir = string.IsNullOrWhiteSpace(_settings.DataDir)
            ? Path.Combine(AppContext.BaseDirectory, "data")
            : _settings.DataDir;
        Directory.CreateDirectory(dir);
        return dir;
    }

    public string ResolveDbPath() => Path.Combine(ResolveDataDir(), "qbank.sqlite");

    private (DatabaseSettings Database, string Path)? _startedDatabase;
    public bool DatabaseRestartPending => Status != ServerStatus.Stopped &&
        _startedDatabase != (_settings.Database, ResolveDbPath());

    // ================================================================ 进程管理

    public async Task StartAsync()
    {
        if (!_settings.IsLocal) return;
        if (Status != ServerStatus.Stopped) return;

        await _gate.WaitAsync();
        try
        {
            if (Status != ServerStatus.Stopped) return;

            var exe = ResolveServerPath();
            if (exe is null)
            {
                _log.Error(LogSources.Server, "找不到 QBank.Server 可执行文件，请在设置里手动指定路径");
                Raise("启动失败", "找不到 QBank.Server 可执行文件。请在「设置 → 服务进程」里指定它的路径。", isError: true);
                return;
            }

            Status = ServerStatus.Starting;
            _expectExit = false;
            _restartCancelled = false;

            var dataDir = ResolveDataDir();
            var dbPath = ResolveDbPath();
            _log.Info(LogSources.Server, $"启动 {exe}");
            _log.Info(LogSources.Server, $"数据目录 {dataDir}");
            _log.Info(LogSources.Server, $"监听 http://0.0.0.0:{_settings.Port}");

            var psi = new ProcessStartInfo
            {
                FileName = exe,
                // 工作目录留在服务端自己的目录：它是 content root，wwwroot/editor 与
                // appsettings.json 都按它解析；数据路径由 QBANK_DB 显式给绝对路径。
                WorkingDirectory = Path.GetDirectoryName(exe)!,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            if (exe.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
            {
                psi.ArgumentList.Add(exe);
                psi.FileName = "dotnet";
            }

            psi.Environment["ASPNETCORE_URLS"] = $"http://0.0.0.0:{_settings.Port}";
            _settings.Database.Apply(psi, dbPath);
            _startedDatabase = (_settings.Database, dbPath);
            if (!string.IsNullOrWhiteSpace(_settings.AdminIdentifier))
                psi.Environment["QBANK_ADMIN_ID"] = _settings.AdminIdentifier;
            // 只有填了密码才传：留空时由服务端自己生成并打印，管理端再从日志里捞。
            if (!string.IsNullOrWhiteSpace(_settings.AdminPassword))
                psi.Environment["QBANK_ADMIN_PASSWORD"] = _settings.AdminPassword;

            var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            proc.OutputDataReceived += (_, e) => OnServerOutput(e.Data);
            proc.ErrorDataReceived += (_, e) => { if (e.Data is not null) _log.Error(LogSources.Server, e.Data); };
            proc.Exited += (_, _) => OnProcessExited(proc);

            if (!proc.Start())
            {
                Status = ServerStatus.Stopped;
                _log.Error(LogSources.Server, "进程启动失败");
                Raise("启动失败", "服务端进程启动失败，详情见日志页。", isError: true);
                return;
            }

            _process = proc;
            _startedAt = DateTimeOffset.Now;
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();

            // 轮询 /healthz 直到就绪。首次启动要建库、跑 schema 补齐、加载渲染资产，
            // 60 秒仍不够时给到 90 秒；期间进程死了就直接走退出处理。
            var deadline = DateTimeOffset.Now.AddSeconds(90);
            while (DateTimeOffset.Now < deadline)
            {
                if (proc.HasExited)
                {
                    OnProcessExited(proc);
                    return;
                }
                if (await PingOnceAsync())
                {
                    Status = ServerStatus.Running;
                    _restartAttempts = 0;   // 就绪即清零退避计数
                    _log.Info(LogSources.Server, $"服务端已就绪：{BaseUrl}");
                    Raise("服务端已就绪", $"{BaseUrl} 可以访问了。", isError: false);
                    return;
                }
                await Task.Delay(400);
            }

            // 探活超时：进程活着但服务不可用，必须主动结束，否则留下占端口的孤儿。
            _log.Error(LogSources.Server, "等待服务端就绪超时（90s）");
            _expectExit = true;
            Status = ServerStatus.Stopped;
            TryKill(proc);
            Raise("启动超时", "服务端 90 秒内没有就绪，已停止。请查看日志页排查。", isError: true);
        }
        catch (Exception ex)
        {
            Status = ServerStatus.Stopped;
            _log.Error(LogSources.Server, $"启动异常 {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task StopAsync()
    {
        // 用户显式要求保持停止：作废排队中的自动重启
        _restartCancelled = true;
        _restartAttempts = 0;

        if (_process is null || _process.HasExited)
        {
            Status = ServerStatus.Stopped;
            return;
        }

        await _gate.WaitAsync();
        try
        {
            if (_process is null || _process.HasExited) { Status = ServerStatus.Stopped; return; }

            Status = ServerStatus.Stopping;
            _log.Info(LogSources.Server, "正在停止服务端…");
            _expectExit = true;
            TryKill(_process);
            await _process.WaitForExitAsync();
        }
        catch (Exception ex)
        {
            _log.Error(LogSources.Server, $"停止失败 {ex.Message}");
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task RestartAsync()
    {
        await StopAsync();
        await Task.Delay(300);
        await StartAsync();
    }

    /// <summary>处理子进程的一行输出：进日志总线，并顺手捞初始密码。</summary>
    private void OnServerOutput(string? line)
    {
        if (line is null) return;
        _log.Info(LogSources.Server, line);

        var match = BootstrapPasswordPattern.Match(line);
        if (!match.Success) return;

        var password = match.Groups["pwd"].Value.Trim();
        if (password.Length == 0) return;

        _settings.AdminPassword = password;
        try { _settings.Save(); } catch { /* 存不下也不影响展示 */ }

        _log.Info(LogSources.Admin, "已从服务端输出里捕获初始管理员密码，保存在本机设置中");
        try { BootstrapPasswordFound?.Invoke(password); } catch { /* 订阅方异常不影响读取 */ }
    }

    private void OnProcessExited(Process proc)
    {
        var exitCode = -1;
        try { exitCode = proc.ExitCode; } catch { /* 退出码可能不可读 */ }

        // 幂等：Exited 事件与 StartAsync 的兜底调用都可能进来，只有第一次生效
        if (!ReferenceEquals(_process, proc)) return;

        var expected = _expectExit;
        _expectExit = false;
        _process = null;
        _startedAt = null;
        Status = ServerStatus.Stopped;

        _log.Info(LogSources.Server, $"服务端进程退出，退出码 {exitCode}");

        if (expected)
        {
            if (!_disposed) Raise("服务端已停止", "服务端进程已按你的操作停止。", isError: false);
            return;
        }

        Raise("服务端意外退出", $"退出码 {exitCode}。{( _settings.AutoRestartServer ? "正在尝试自动重启。" : "")}", isError: true);

        if (!_settings.AutoRestartServer || _disposed || _restartCancelled) return;

        var attempt = ++_restartAttempts;
        if (attempt > MaxRestartAttempts)
        {
            Raise("已放弃自动重启", $"连续 {MaxRestartAttempts} 次重启失败，请检查日志与端口占用后手动启动。", isError: true);
            return;
        }

        var delaySeconds = (int)Math.Min(30, Math.Pow(2, attempt - 1));
        _log.Warn(LogSources.Server, $"第 {attempt} 次自动重启，{delaySeconds}s 后重试");
        _ = RestartAfterDelayAsync(TimeSpan.FromSeconds(delaySeconds));
    }

    private async Task RestartAfterDelayAsync(TimeSpan delay)
    {
        try
        {
            await Task.Delay(delay);
            if (_disposed || _restartCancelled) return;
            await StartAsync();
        }
        catch (Exception ex)
        {
            _log.Error(LogSources.Server, $"自动重启异常 {ex.GetType().Name}: {ex.Message}");
        }
    }

    // ================================================================ 探活

    /// <summary>探活并返回延迟（毫秒）；不可达返回 -1。远程模式下也走这里。</summary>
    public async Task<(bool Ok, long LatencyMs)> PingAsync()
    {
        var sw = Stopwatch.StartNew();
        var ok = await PingOnceAsync();
        return (ok, ok ? sw.ElapsedMilliseconds : -1);
    }

    private async Task<bool> PingOnceAsync()
    {
        try
        {
            using var resp = await _http.GetAsync($"{BaseUrl}/healthz");
            return resp.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    private void Raise(string title, string body, bool isError)
    {
        try { Notice?.Invoke(new HostNotice(title, body, isError)); } catch { /* 订阅方异常不影响守护 */ }
    }

    private static void TryKill(Process p)
    {
        try { p.Kill(entireProcessTree: true); }
        catch
        {
            // 兜底：Windows 下用 taskkill 强杀进程树
            ForceKillByPid(p.Id);
        }
    }

    /// <summary>用 taskkill 强杀指定进程树（Windows 专用，失败即放弃）。</summary>
    private static void ForceKillByPid(int pid)
    {
        if (!OperatingSystem.IsWindows()) return;
        try
        {
            using var killer = Process.Start(new ProcessStartInfo("taskkill", $"/PID {pid} /T /F")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            killer?.WaitForExit(5000);
        }
        catch { /* 已尽力 */ }
    }

    // ================================================================ 收尾

    /// <summary>
    /// 退出时的同步收尾：只发终止信号不等结果（同步接口没有等待的余地）。
    /// 真正会等待进程退出的路径是 <see cref="ShutdownAsync"/>。
    ///
    /// <para>
    /// <b>_gate 不在这里释放</b>：它可能正被尚未返回的 Start/Stop 持有（那些方法在 finally 里
    /// Release），提前 Dispose 会让它们抛 ObjectDisposedException。SemaphoreSlim 未用到
    /// AvailableWaitHandle 时不持有非托管资源，交给 GC 即可。
    /// </para>
    /// </summary>
    public void Dispose()
    {
        _disposed = true;
        _restartCancelled = true;
        _expectExit = true;
        if (_process is { HasExited: false } p) TryKill(p);
        _http.Dispose();
    }

    /// <summary>退出程序的完整收尾：停掉子进程并<b>等它真的退出</b>，避免占着端口的孤儿进程。</summary>
    public async Task ShutdownAsync(TimeSpan? timeout = null)
    {
        _disposed = true;
        _restartCancelled = true;
        _expectExit = true;

        var proc = _process;
        if (proc is null || proc.HasExited) return;

        _log.Info(LogSources.Server, "正在停止服务端…");
        TryKill(proc);

        var budget = timeout ?? TimeSpan.FromSeconds(5);
        try
        {
            await proc.WaitForExitAsync(new CancellationTokenSource(budget).Token);
        }
        catch (OperationCanceledException)
        {
            ForceKillByPid(proc.Id);
            try { await proc.WaitForExitAsync(new CancellationTokenSource(TimeSpan.FromSeconds(3)).Token); }
            catch { /* 已尽力，交给 Dispose 兜底 */ }
        }
        catch { /* 已尽力 */ }
    }
}

/// <summary>开机自启（Windows：HKCU\Software\Microsoft\Windows\CurrentVersion\Run）。</summary>
public static class Autostart
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "QBank.Admin";

    /// <summary>当前是否已登记开机自启。</summary>
    public static bool IsEnabled()
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey);
            return key?.GetValue(ValueName) is string s && s.Length > 0;
        }
        catch { return false; }
    }

    /// <summary>
    /// 写入 / 删除开机自启项；失败返回 false（不抛，由界面提示）。
    /// <paramref name="minimized"/> 为真时命令行带 <c>--minimized</c>，开机后直接进托盘。
    /// </summary>
    public static bool Set(bool enabled, bool minimized = false)
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey, writable: true)
                            ?? Registry.CurrentUser.CreateSubKey(RunKey);
            if (key is null) return false;

            if (enabled)
            {
                var exe = Environment.ProcessPath;
                if (string.IsNullOrEmpty(exe)) return false;
                key.SetValue(ValueName, minimized ? $"\"{exe}\" --minimized" : $"\"{exe}\"");
            }
            else
            {
                key.DeleteValue(ValueName, throwOnMissingValue: false);
            }
            return true;
        }
        catch { return false; }
    }
}
