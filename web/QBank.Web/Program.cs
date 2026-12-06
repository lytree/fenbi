using QBank.Web;

// Web 端本地优先服务：独立于中心服务端运行，本地 SQLite 保存题库 / 作答，
// 需要多设备时再由前端登录中心服务端做同步或备份上传。
var app = WebClientApp.Build(args);
app.Run();

public partial class Program { }
