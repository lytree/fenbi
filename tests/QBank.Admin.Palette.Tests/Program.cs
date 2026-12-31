using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Styling;
using Avalonia.Threading;
using QBank.Admin;
using QBank.Admin.ViewModels;

internal sealed class PaletteApp : App
{
    // Intentionally bypass normal Admin services, settings, tray, mutex and server startup.
    public override void OnFrameworkInitializationCompleted() { }
}

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if(args.Length!=1) return 2;
        try
        {
            var evidence=Path.GetFullPath(args[0]);
            Directory.CreateDirectory(evidence);
            var path=Path.Combine(evidence,Guid.NewGuid().ToString("N")+".txt");
            if(ImportViewModel.ValidateSelection(new ImportItem(path))==null)throw new Exception("missing file accepted");
            using(File.Create(path)){}
            if(ImportViewModel.ValidateSelection(new ImportItem(path))==null)throw new Exception("empty file accepted");
            File.AppendAllText(path,"QA");
            if(ImportViewModel.ValidateSelection(new ImportItem(path))!=null)throw new Exception("readable file rejected");
            Console.WriteLine("PASS import preflight");
            Directory.CreateDirectory(evidence);
            AppBuilder.Configure<PaletteApp>().UsePlatformDetect().SetupWithoutStarting();
            foreach(var dark in new[]{false,true})
            {
                Application.Current!.RequestedThemeVariant=dark?ThemeVariant.Dark:ThemeVariant.Light;
                var primary=new Button{Content="Save changes",Classes={"btn","btn-primary"},Width=190};
                var secondary=new Button{Content="Cancel",Classes={"btn","btn-secondary"},Width=190};
                var panel=new StackPanel{Spacing=14,Margin=new Thickness(20),Children={primary,secondary}};
                var window=new Window{Width=380,Height=220,ShowInTaskbar=false,Position=new PixelPoint(-20000,-20000),Content=panel};
                try
                {
                    window.Show();
                    Dispatcher.UIThread.RunJobs();
                    primary.ApplyTemplate();
                    window.Measure(new Size(380,220));
                    window.Arrange(new Rect(0,0,380,220));
                    Dispatcher.UIThread.RunJobs();
                    var expectedBg=Color.Parse(dark?"#8FC4FF":"#0062CE");
                    var expectedFg=Color.Parse(dark?"#15202B":"#FFFFFF");
                    var actualBg = primary.Background is ISolidColorBrush solid && solid.Color == expectedBg;
                    if(!actualBg || primary.Foreground is not ISolidColorBrush fg || fg.Color!=expectedFg ||
                       secondary.Background is ISolidColorBrush sb && sb.Color==expectedBg)
                        throw new InvalidOperationException($"Admin button style mismatch dark={dark}: {primary.Background} {primary.Foreground}");
                    var variant = dark?ThemeVariant.Dark:ThemeVariant.Light;
                    var expectedResources = new Dictionary<string,string>{
                        ["Brush.Accent"]=dark?"#8FC4FF":"#0062CE",
                        ["Brush.SidebarAccent"]=dark?"#A6D1FF":"#0062CE",
                        ["Brush.BgPrimary"]=dark?"#2C2C2E":"#FFFFFF",
                        ["Brush.BgSecondary"]=dark?"#1C1C1E":"#F2F2F7",
                        ["Brush.Success"]=dark?"#9AD5AC":"#176B40"
                    };
                    foreach(var pair in expectedResources)
                    {
                        if(!Application.Current.Resources.TryGetResource(pair.Key,variant,out var value) ||
                            value is not ISolidColorBrush actual || actual.Color != Color.Parse(pair.Value))
                            throw new InvalidOperationException($"Theme resource mismatch {pair.Key}: {value}");
                    }
                    if(!Application.Current.Resources.TryGetResource("SystemAccentColor",variant,out var system) ||
                        system is not Color systemColor || systemColor != Color.Parse(dark?"#8FC4FF":"#0062CE"))
                        throw new InvalidOperationException("System accent mismatch");
                    using var bitmap=new RenderTargetBitmap(new PixelSize(380,220),new Vector(96,96));
                    bitmap.Render(window);
                    bitmap.Save(Path.Combine(evidence,dark?"admin-dark.png":"admin-light.png"),new PngBitmapEncoderOptions());
                    Console.WriteLine($"PASS actual Avalonia button style {(dark?"dark":"light")}");
                }
                finally { window.Close(); }
            }
            return 0;
        }
        catch(Exception e) { Console.Error.WriteLine(e); return 1; }
    }
}
