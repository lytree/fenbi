using QBank.Lecture;

namespace QBank.Lecture.Assistant;

internal sealed record AssistantPreferences(string Host,string Origin,int Minutes)
{
    internal static AssistantPreferences Load(string file,string legacyOrigin,string[] hosts)
    {
        string host=hosts.FirstOrDefault()??"",origin="http://127.0.0.1:8787";int minutes=5;
        try{if(File.Exists(legacyOrigin))origin=LaunchTicket.NormalizeOrigin(File.ReadAllText(legacyOrigin)).GetLeftPart(UriPartial.Authority);}catch{}
        try
        {
            if(File.Exists(file))
            {
                var lines=File.ReadAllLines(file);
                if(lines.Length==3)
                {
                    if(hosts.Contains(lines[0]))host=lines[0];
                    origin=LaunchTicket.NormalizeOrigin(lines[1]).GetLeftPart(UriPartial.Authority);
                    if(int.TryParse(lines[2],out int n)&&n is >=1 and <=120)minutes=n;
                }
            }
        }catch{}
        return new(host,origin,minutes);
    }
    internal static AssistantPreferences Validate(string host,string origin,string minutes,string[] available)
    {
        if(available.Length>0&&!available.Contains(host))throw new ArgumentException("请选择已安装的演示软件。");
        if(available.Length==0)host="";
        if(!int.TryParse(minutes,out int n)||n is <1 or >120)throw new ArgumentException("默认计时请输入 1–120 分钟。");
        return new(host,LaunchTicket.NormalizeOrigin(origin).GetLeftPart(UriPartial.Authority),n);
    }
    internal void Save(string file)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        string temp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{File.WriteAllLines(temp,[Host,Origin,Minutes.ToString(System.Globalization.CultureInfo.InvariantCulture)]);File.Move(temp,file,true);}
        finally{try{File.Delete(temp);}catch{}}
    }
}
