using System.Diagnostics;
using System.Runtime.InteropServices;

namespace QBank.Admin.Services;

/// <summary>
/// 工作集回收：把本进程的物理页交还给系统。
///
/// <para>
/// 管理端是常驻托盘的桌面程序，窗口藏起来以后用户不会再看到它，但托管堆只是内存的
/// 一小块 —— 大头是 JIT 代码页、Skia 的字形 / 图片缓存、GPU 后端缓冲，这些一旦被触达
/// 就会一直占着物理页。窗口隐藏时调一次 <c>EmptyWorkingSet</c>，Windows 会把这些页
/// 转成 standby（仍然属于本进程，下次显示时按需缺页回来），任务管理器里的数字立刻降下来。
/// </para>
///
/// <para>
/// 这只是「让常驻程序不白占物理内存」，不是泄漏修复：私有提交（Private Bytes）不变，
/// 窗口重新显示后工作集会自己涨回去。非 Windows 平台直接跳过（其它系统的等价物
/// 是 <c>madvise(MADV_DONTNEED)</c>，托管侧拿不到，收益也不明显）。
/// </para>
/// </summary>
internal static class MemoryTrim
{
    /// <summary>回收当前进程的工作集；失败不影响任何功能。</summary>
    public static void TrimWorkingSet()
    {
        if (!OperatingSystem.IsWindows()) return;

        try
        {
            using var self = Process.GetCurrentProcess();
            EmptyWorkingSet(self.Handle);
        }
        catch
        {
            // 权限/沙箱限制下可能拿不到句柄：交还失败就算了，不能影响隐藏窗口
        }
    }

    [DllImport("psapi.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool EmptyWorkingSet(IntPtr hProcess);
}
