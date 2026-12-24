using System.Text.Json;
using System.Text.Json.Serialization;

namespace QBank.Admin.Services;

/// <summary>管理端连接方式。</summary>
public enum ManageMode
{
    /// <summary>本地托管：管理端负责拉起 / 停止 QBank.Server 子进程。</summary>
    Local,

    /// <summary>远程连接：服务端已经跑在别处（或手动起的），管理端只连过去看与改。</summary>
    Remote,
}

/// <summary>
/// 管理端设置（JSON 持久化到用户应用数据目录）。
/// 落盘位置：<c>%APPDATA%/QBank.Admin/settings.json</c>，仅本机。
/// </summary>
public sealed class AdminSettings
{
    // ---------------------------------------------------------------- 连接

    /// <summary>本地托管 / 远程连接。</summary>
    public ManageMode Mode { get; set; } = ManageMode.Local;

    /// <summary>远程模式下的服务端地址，如 <c>http://192.168.1.10:8787</c>。</summary>
    public string RemoteUrl { get; set; } = "";

    /// <summary>本地模式的监听端口。服务端监听 <c>0.0.0.0:&lt;port&gt;</c>，局域网设备才连得上。</summary>
    public int Port { get; set; } = 8787;

    // ---------------------------------------------------------------- 服务进程

    /// <summary>QBank.Server 可执行文件（或托管 dll）路径；留空则自动探测。</summary>
    public string ServerExePath { get; set; } = "";

    /// <summary>数据目录（数据库与图片都在这里）；留空用管理端 exe 同级的 <c>data/</c>。</summary>
    public string DataDir { get; set; } = "";

    public DatabaseSettings Database { get; set; } = new();

    /// <summary>管理端启动时自动拉起服务端。</summary>
    public bool AutoStartServer { get; set; } = true;

    /// <summary>服务端意外退出（非本端主动停止）时自动重启，带指数退避与次数上限。</summary>
    public bool AutoRestartServer { get; set; } = true;

    // ---------------------------------------------------------------- 账号

    /// <summary>管理员账号。首次启动会用它 + <see cref="AdminPassword"/> 引导建号。</summary>
    public string AdminIdentifier { get; set; } = "admin";

    /// <summary>
    /// 管理员明文密码 —— <b>只为本机记住并展示给用户</b>。
    /// <para>
    /// 数据库里只有哈希：服务端首次建号时会把初始密码打在 stdout，管理端把子进程的输出
    /// 接进日志，顺手从 <c>[qbank] 初始密码：xxx</c> 里把值捞出来存这里。用户在网页里
    /// 改过密码后这里就过期了，改密以网页 / 设置页为准。
    /// </para>
    /// </summary>
    public string AdminPassword { get; set; } = "";

    /// <summary>服务端就绪后自动用记住的凭据登录（概览页的统计要靠它）。</summary>
    public bool AutoLogin { get; set; } = true;

    // ---------------------------------------------------------------- 界面 / 行为

    /// <summary>界面主题：light / dark。</summary>
    public string Theme { get; set; } = "light";

    /// <summary>心跳采样间隔（秒）：概览页按这个节奏探活并刷新统计。</summary>
    public int HealthIntervalSeconds { get; set; } = 5;

    /// <summary>开机自启（Windows 写 HKCU Run 键，其它平台暂不处理）。</summary>
    public bool LaunchOnSystemStartup { get; set; }

    /// <summary>点主窗口的关闭按钮时缩到托盘，管理端与服务端继续在后台跑。</summary>
    public bool CloseToTray { get; set; } = true;

    /// <summary>启动时直接进托盘不弹窗（开机自启建议打开）。</summary>
    public bool StartMinimized { get; set; }

    public const int MinHealthIntervalSeconds = 2;
    public const int MaxHealthIntervalSeconds = 120;

    private static string DirPath
    {
        get
        {
            var dir = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            if (string.IsNullOrEmpty(dir)) dir = AppContext.BaseDirectory;
            return Path.Combine(dir, "QBank.Admin");
        }
    }

    public static string FilePath => Path.Combine(DirPath, "settings.json");

    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter() },
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    public static AdminSettings Load()
    {
        try
        {
            if (File.Exists(FilePath))
            {
                var loaded = JsonSerializer.Deserialize<AdminSettings>(File.ReadAllText(FilePath), JsonOpts);
                if (loaded is not null) return Normalize(loaded);
            }
        }
        catch
        {
            // 配置损坏时回退默认值，避免管理端打不开
        }
        return new AdminSettings();
    }

    /// <summary>把越界/非法值夹回可用区间；载入与保存两处都调用，手改 JSON 也不会炸。</summary>
    public static AdminSettings Normalize(AdminSettings s)
    {
        if (s.Port is < 1 or > 65535) s.Port = 8787;
        if (s.HealthIntervalSeconds is < MinHealthIntervalSeconds or > MaxHealthIntervalSeconds)
            s.HealthIntervalSeconds = 5;
        s.RemoteUrl = (s.RemoteUrl ?? "").Trim().TrimEnd('/');
        s.ServerExePath = (s.ServerExePath ?? "").Trim();
        s.DataDir = (s.DataDir ?? "").Trim();
        s.AdminIdentifier = string.IsNullOrWhiteSpace(s.AdminIdentifier) ? "admin" : s.AdminIdentifier.Trim();
        s.AdminPassword ??= "";
        s.Database ??= new();
        s.Theme = s.Theme == "dark" ? "dark" : "light";
        return s;
    }

    public TimeSpan HealthInterval =>
        TimeSpan.FromSeconds(Math.Clamp(HealthIntervalSeconds, MinHealthIntervalSeconds, MaxHealthIntervalSeconds));

    /// <summary>保存并在字段真的变了时广播，供宿主 / 各页面同步。</summary>
    public void Save()
    {
        var beforeUrl = BaseUrl;
        Normalize(this);
        Directory.CreateDirectory(DirPath);
        File.WriteAllText(FilePath, JsonSerializer.Serialize(this, JsonOpts));
        if (!string.Equals(beforeUrl, BaseUrl, StringComparison.OrdinalIgnoreCase))
            Changed?.Invoke();
    }

    /// <summary>连接目标（端口 / 模式 / 远程地址）变化时触发。</summary>
    public event Action? Changed;

    /// <summary>管理端访问服务端的根地址。</summary>
    public string BaseUrl => Mode == ManageMode.Remote && RemoteUrl.Length > 0
        ? RemoteUrl
        : $"http://127.0.0.1:{Port}";

    /// <summary>是否由本端托管服务进程。</summary>
    public bool IsLocal => Mode == ManageMode.Local;
}
