using System.Runtime.InteropServices;
using Avalonia;

namespace QBank.Admin;

internal static class Program
{
    /// <summary>
    /// 进程级命名互斥体：同一用户会话只允许跑一个管理端。
    /// 两个实例会各自尝试拉起一个 QBank.Server 抢同一个端口，
    /// 表现为「第二个窗口里服务永远起不来」，不如直接挡住。
    /// </summary>
    private const string InstanceMutexName = "QBank.Admin.SingleInstance";

    /// <summary>
    /// 第二个实例被挡下时用它戳一下已经在跑的那只：让它把（可能缩在托盘里的）窗口叫回来。
    /// 没有它，用户再点一次图标只会看到"已经在运行"的提示，却找不到被藏起来的窗口。
    /// </summary>
    public const string ActivateEventName = "QBank.Admin.ActivateWindow";

    private static Mutex? _instanceMutex;

    [STAThread]
    public static void Main(string[] args)
    {
        if (!TryAcquireSingleInstance())
        {
            ActivateRunningInstance();
            return;
        }

        try
        {
            BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);
        }
        finally
        {
            ReleaseSingleInstance();
        }
    }

    public static AppBuilder BuildAvaloniaApp() => AppBuilder.Configure<App>()
        .UsePlatformDetect()
        .LogToTrace();

    /// <summary>取得单实例所有权；已有实例在跑时返回 false。</summary>
    private static bool TryAcquireSingleInstance()
    {
        try
        {
            _instanceMutex = new Mutex(initiallyOwned: true, InstanceMutexName, out var createdNew);
            if (createdNew) return true;

            // 未取得所有权就不释放（否则会抛），仅关闭句柄
            _instanceMutex.Dispose();
            _instanceMutex = null;
            return false;
        }
        catch
        {
            // 互斥体不可用（受限沙箱等）时放行，避免管理端彻底打不开
            _instanceMutex = null;
            return true;
        }
    }

    private static void ReleaseSingleInstance()
    {
        if (_instanceMutex is null) return;
        try
        {
            _instanceMutex.ReleaseMutex();
        }
        catch (ApplicationException)
        {
            // 未持有所有权（走了上面的放行分支）——无需释放
        }
        finally
        {
            _instanceMutex.Dispose();
            _instanceMutex = null;
        }
    }

    /// <summary>戳一下已有实例把窗口叫回来；事件不可用时退回系统弹窗。</summary>
    private static void ActivateRunningInstance()
    {
        // 命名事件是 Windows 独有的通道（Unix 上 EventWaitHandle 建不起来）：
        // 别的平台只能退到「已经在运行」的提示，用户自己从托盘 / 任务栏切回去。
        if (OperatingSystem.IsWindows())
        {
            try
            {
                if (EventWaitHandle.TryOpenExisting(ActivateEventName, out var handle))
                {
                    using (handle) handle.Set();
                    return;
                }
            }
            catch
            {
                // 落到下面的弹窗
            }
        }

        NotifyAlreadyRunning();
    }

    /// <summary>提示已有实例在运行（Avalonia 尚未启动，直接调系统弹窗）。</summary>
    private static void NotifyAlreadyRunning()
    {
        const string title = "题库管理端";
        const string body = "题库管理端已经在运行了：窗口可能缩在托盘里，点一下托盘图标就能打开。";

        if (OperatingSystem.IsWindows())
        {
            // MB_OK | MB_ICONINFORMATION | MB_SETFOREGROUND | MB_TOPMOST
            const uint flags = 0x00000000u | 0x00000040u | 0x00010000u | 0x00040000u;
            MessageBoxW(IntPtr.Zero, body, title, flags);
            return;
        }

        Console.Error.WriteLine(body);
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);
}
