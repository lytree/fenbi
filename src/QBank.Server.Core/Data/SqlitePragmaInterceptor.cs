using System.Data.Common;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace QBank.Server.Data;

/// <summary>
/// SQLite 连接级 PRAGMA。
///
/// <para>
/// 这些设置都是<b>按连接</b>生效的，所以不能只在启动时对一条连接跑一次（旧代码就是这么做的，
/// 结果是 EF 每次新开的连接都拿默认值）。挂成 EF 拦截器以后，池化连接每次打开都统一收敛：
/// </para>
/// <list type="bullet">
/// <item><c>journal_size_limit</c>：checkpoint 之后把 -wal 截回上限。之前 279MB 的库养出了
///       47MB 的 WAL，就是这么长出来的 —— WAL 本身不吃进程内存，但一次大 checkpoint
///       会把整段页读进 SQLite 的页缓存，表现为内存/IO 的尖峰。</item>
/// <item><c>wal_autocheckpoint</c>：512 页（约 2MB）就自动 checkpoint，别等默认的 1000 页。</item>
/// <item><c>synchronous</c>：WAL 下用 NORMAL 是安全的（断电最多丢最后一个事务），比 FULL 少一次 fsync。</item>
/// <item><c>busy_timeout</c>：管理端 CLI 导入会和服务端同时写同一个库，等一下比立刻报 locked 友好。</item>
/// <item><c>cache_size</c>：每条连接最多约 1MiB 页缓存（SQLite 默认约 2MiB），
///       降低多条连接的空闲驻留；热数据仍由操作系统文件缓存兜底。</item>
/// </list>
/// </summary>
public sealed class SqlitePragmaInterceptor : DbConnectionInterceptor
{
    private const string Pragmas = """
        PRAGMA journal_size_limit = 16777216;
        PRAGMA wal_autocheckpoint = 512;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA cache_size = -1024;
        """;

    public override void ConnectionOpened(DbConnection connection, ConnectionEndEventData eventData)
        => Apply(connection);

    public override async Task ConnectionOpenedAsync(
        DbConnection connection, ConnectionEndEventData eventData, CancellationToken cancellationToken = default)
        => await ApplyAsync(connection, cancellationToken);

    private static void Apply(DbConnection connection)
    {
        using var command = connection.CreateCommand();
        command.CommandText = Pragmas;
        command.ExecuteNonQuery();
    }

    private static async Task ApplyAsync(DbConnection connection, CancellationToken cancellationToken)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = Pragmas;
        await command.ExecuteNonQueryAsync(cancellationToken);
    }
}
