using Microsoft.Win32;

namespace QBank.Desktop;

/// <summary>Native learner chrome; content colors and saved annotation ink are independent.</summary>
internal readonly record struct DesktopPalette(
    uint Canvas, uint Surface, uint Text, uint Muted, uint Accent, uint AccentHover,
    uint AccentPressed, uint OnAccent, uint SelectedBackground, uint Border,
    uint Hover, uint Pressed, uint Disabled, uint DisabledText, uint Danger, bool Dark)
{
    internal static DesktopPalette Light => new(0xF2F2F7, 0xFFFFFF, 0x1C1C1E, 0x58585F,
        0x0062CE, 0x0055B8, 0x00479E, 0xFFFFFF, 0xE3EFFD, 0xD1D1D6,
        0xE5E5EA, 0xD1D1D6, 0xE5E5EA, 0x91919A, 0xB42331, false);
    internal static DesktopPalette DarkMode => new(0x1C1C1E, 0x2C2C2E, 0xF2F2F7, 0xB9B9C0,
        0x8FC4FF, 0xA6D1FF, 0x79B6F1, 0x15202B, 0x263B51, 0x48484A,
        0x242426, 0x303036, 0x303036, 0x898791, 0xF3A7AD, true);

    internal uint ButtonPrimary => Accent;
    internal uint ButtonHover => AccentHover;
    internal uint ButtonPressed => AccentPressed;
    internal uint ButtonForeground => OnAccent;
    internal uint ButtonOutline => Dark ? 0x99C9FFu : Accent;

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
