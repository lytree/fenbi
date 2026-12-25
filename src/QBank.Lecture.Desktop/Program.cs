using System.Windows;

namespace QBank.Lecture;

/// <summary>Headless STA renderer. It is never the protocol handler or a resident controller.</summary>
public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        if(args.Length!=1||args[0]!="--export-stdin-v1"||!Console.IsInputRedirected||!Console.IsOutputRedirected)return 2;
        ExportRequest request;
        try{request=ExportWire.ReadRequest(Console.OpenStandardInput());}
        catch{Console.WriteLine(ExportWire.Result(new(false,0,"无效导出请求")));return 2;}
        using var cancel=new CancellationTokenSource();
        _=Task.Run(async()=>{try{var b=new byte[1];await Console.OpenStandardInput().ReadExactlyAsync(b);cancel.Cancel();}catch{try{cancel.Cancel();}catch{}}});
        var app=new Application{ShutdownMode=ShutdownMode.OnExplicitShutdown};
        app.Startup+=async(_,_)=>
        {
            try{int count=await ExportJob.Run(request,cancel.Token);Console.WriteLine(ExportWire.Result(new(true,count,"已生成 PPTX")));app.Shutdown(0);}
            catch(OperationCanceledException){Console.WriteLine(ExportWire.Result(new(false,0,"导出已取消")));app.Shutdown(1);}
            catch(ServerException e){Console.WriteLine(ExportWire.Result(new(false,0,$"中心请求失败（{e.Status}）")));app.Shutdown(1);}
            catch(Exception){Console.WriteLine(ExportWire.Result(new(false,0,"导出失败：请检查试卷、权限、资源和保存路径")));app.Shutdown(1);}
        };
        return app.Run();
    }
}