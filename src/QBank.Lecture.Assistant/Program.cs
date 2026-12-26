using QBank.Lecture;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
namespace QBank.Lecture.Assistant;
internal static class Program
{
    internal static AssistantState? Ui;
    internal static LaunchTicket? Initial;
    internal static string[]? SmokeArgs;
    [STAThread]
    public static int Main(string[] args)
    {
        NativeUi.SetProcessDpiAwarenessContext((nint)(-4));
        if(args.Length==2&&args[0]=="--smoke-model")return Smoke.Model(args[1]);
        if(args.Length>=1&&args[0].StartsWith("--smoke-",StringComparison.Ordinal))
        {SmokeArgs=args;return RunWindows();}
        try{if(args.Length>1)throw new ArgumentException();if(args.Length==1&&args[0]!="qbank-lecture://annotate?v=1")Initial=LaunchTicket.Parse(args[0]);}
        catch{NativeUi.Notice("无效的讲题启动链接。请从题库重新打开。");return 2;}
        var sid=WindowsIdentity.GetCurrent().User?.Value??Environment.UserName;
        var tag=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sid)))[..20];
        using var mutex=new Mutex(true,@"Local\QBank.Lecture."+tag,out bool first);
        string pipe="QBank.Lecture."+tag;
        if(!first)
        {
            try{using var client=new NamedPipeClientStream(".",pipe,PipeDirection.Out,PipeOptions.CurrentUserOnly);client.Connect(4000);using var writer=new StreamWriter(client,new UTF8Encoding(false)){AutoFlush=true};writer.WriteLine(Initial!=null?args[0]:"FOCUS");}
            catch{NativeUi.Notice("现有放映助手未响应。");}
            return 0;
        }
        using var stop=new CancellationTokenSource();
        _=Task.Run(()=>Listen(pipe,stop.Token));
        int result=RunWindows();
        stop.Cancel();mutex.ReleaseMutex();return result;
    }
    static async Task Listen(string name,CancellationToken ct)
    {
        while(!ct.IsCancellationRequested)
        {
            try
            {
                await using var pipe=new NamedPipeServerStream(name,PipeDirection.In,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(ct);
                using var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct);timeout.CancelAfter(TimeSpan.FromSeconds(2));
                byte[] b=new byte[257];int n=0;
                while(n<b.Length){int got=await pipe.ReadAsync(b.AsMemory(n,b.Length-n),timeout.Token);if(got==0)break;n+=got;if(Array.IndexOf(b,(byte)10,0,n)>=0)break;}
                if(n==0||n>=b.Length)continue;
                string raw=Encoding.UTF8.GetString(b,0,n).TrimEnd('\r','\n');
                var next=raw=="FOCUS"?null:LaunchTicket.Parse(raw);
                var ui=Ui;if(ui!=null)ui.Post(()=>ui.Activate(next));
            }catch(OperationCanceledException){if(ct.IsCancellationRequested)return;}catch{}
        }
    }
    static int RunWindows()
    {
        using var main=new NativeWindow("Fenbi PPT 批注助手",460,240);
        using var state=new AssistantState(main,Initial,SmokeArgs!=null?Path.Combine(Path.GetFullPath(SmokeArgs[^1]),"preferences"):null);
        Ui=state;main.Build=()=>AssistantView.ControlPanel(state,main);state.InstallTray();
        main.Closed+=()=>{state.Dispose();NativeWindow.Quit();};
        if(SmokeArgs!=null){main.Refresh();main.Enqueue(()=>Smoke.Run(state,SmokeArgs));}
        else{if(!state.TrayAvailable)main.Show();state.StartWatching();if(Initial!=null)main.Enqueue(()=>state.Activate(Initial));}
        return NativeWindow.Run();
    }
}