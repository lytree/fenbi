using System.IO;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Windows;

namespace QBank.Lecture;
public static class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        LaunchTicket? ticket=null;
        try{if(args.Length>1)throw new ArgumentException();if(args.Length==1)ticket=LaunchTicket.Parse(args[0]);}
        catch{MessageBox.Show("无效的讲题启动参数。请从题库重新打开或手动运行讲题工具。","Fenbi 讲题");return;}
        var sid=WindowsIdentity.GetCurrent().User?.Value??Environment.UserName;
        var tag=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sid)))[..20];
        using var mutex=new Mutex(true,@"Local\QBank.Lecture."+tag,out bool first);
        var pipeName="QBank.Lecture."+tag;
        if(!first)
        {
            try
            {
                using var pipe=new NamedPipeClientStream(".",pipeName,PipeDirection.Out,PipeOptions.CurrentUserOnly);
                pipe.Connect(4000);using var wr=new StreamWriter(pipe,new UTF8Encoding(false)){AutoFlush=true};wr.WriteLine(args.Length==1?args[0]:"FOCUS");
            }
            catch{MessageBox.Show("现有讲题窗口暂时无法响应。请切换到该窗口后重试。","Fenbi 讲题");}
            return;
        }
        var app=new Application{ShutdownMode=ShutdownMode.OnMainWindowClose};
        var window=new LectureWindow(ticket);
        using var stop=new CancellationTokenSource();
        _=Task.Run(()=>Listen(pipeName,window,stop.Token));
        app.Run(window);stop.Cancel();mutex.ReleaseMutex();
    }
    private static async Task Listen(string name,LectureWindow window,CancellationToken ct)
    {
        while(!ct.IsCancellationRequested)
        {
            try
            {
                await using var pipe=new NamedPipeServerStream(name,PipeDirection.In,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous|PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(ct);
                using var deadline=CancellationTokenSource.CreateLinkedTokenSource(ct);deadline.CancelAfter(TimeSpan.FromSeconds(2));
                byte[] buf=new byte[257];int n=0;
                while(n<buf.Length)
                {
                    int read=await pipe.ReadAsync(buf.AsMemory(n,buf.Length-n),deadline.Token);
                    if(read==0)break;n+=read;if(Array.IndexOf(buf,(byte)'\n',0,n)>=0)break;
                }
                if(n==0||n>=buf.Length)continue;
                var raw=Encoding.UTF8.GetString(buf,0,n).TrimEnd('\r','\n');
                LaunchTicket? next=raw=="FOCUS"?null:LaunchTicket.Parse(raw);
                _=window.Dispatcher.InvokeAsync(()=>window.ActivateFromProtocol(next));
            }
            catch(OperationCanceledException){if(ct.IsCancellationRequested)return;}
            catch{/* Invalid activations do not alter the active window or expose data. */}
        }
    }
}
