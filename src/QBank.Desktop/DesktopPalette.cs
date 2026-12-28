using Microsoft.Win32;

namespace QBank.Desktop;

/// <summary>Native learner chrome; content colors and saved annotation ink are independent.</summary>
internal readonly record struct DesktopPalette(
    uint Canvas, uint Surface, uint Text, uint Muted, uint Accent, uint AccentHover,
    uint AccentPressed, uint OnAccent, uint SelectedBackground, uint Border,
    uint Hover, uint Pressed, uint Disabled, uint DisabledText, uint Danger, bool Dark)
{
    internal static DesktopPalette Light => new(0xF2F2F6, 0xFFFFFF, 0x222228, 0x5D5D67,
        0x654E92, 0x58427F, 0x4B366E, 0xFFFFFF, 0xEEE7F8, 0xDCDCE3,
        0xEAEAF0, 0xDCDCE3, 0xEAEAF0, 0x91919A, 0x9B4354, false);
    internal static DesktopPalette DarkMode => new(0x1B1B1F, 0x242429, 0xE6E5E9, 0xB8B6BF,
        0xC7B8E8, 0xD4C5EF, 0xC0AEE1, 0x241B35, 0x353044, 0x414149,
        0x29292F, 0x303036, 0x303036, 0x898791, 0xD4AEB4, true);

    internal uint ButtonPrimary => Dark ? 0xC6B4EEu : 0xE2D7F5u;
    internal uint ButtonHover => Dark ? 0xD4C5F5u : 0xD5C4EFu;
    internal uint ButtonPressed => Dark ? 0xB6A3DCu : 0xC9B5E8u;
    internal uint ButtonForeground => Dark ? 0x241B35u : 0x3D2B60u;
    internal uint ButtonOutline => Dark ? 0xA994D6u : 0x8469A8u;

    /// <summary>Read the operating system's app appearance without changing settings.</summary>
    internal static DesktopPalette Current => IsSystemDark() ? DarkMode : Light;

    private static bool IsSystemDark()
    {
        if (!OperatingSystem.IsWindows()) return false;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("AppsUseLightTheme") is int light && light == 0;
        }
        catch (System.Security.SecurityException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        catch (IOException) { return false; }
    }

    internal static uint Bgr(uint rgb) => ((rgb & 255) << 16) | (rgb & 0xFF00) | ((rgb >> 16) & 255);
}
