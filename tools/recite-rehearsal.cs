#:project ../src/QBank.Server.Core/QBank.Server.Core.csproj
#:property PublishAot=false
using Microsoft.EntityFrameworkCore;
using Npgsql;
using QBank.Server.Data;

if (args.Length != 2) throw new ArgumentException("Specify pg_restore and recite_docs.dump.");
var settings = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable("RECITE_REHEARSAL_DB")
    ?? throw new InvalidOperationException("Set RECITE_REHEARSAL_DB"))
{
    SearchPath = "pg_temp", Pooling = false
};
await using var connection = new NpgsqlConnection(settings.ConnectionString);
await connection.OpenAsync();
await using var db = new QBankDbContext(new DbContextOptionsBuilder<QBankDbContext>().UseNpgsql(connection).Options);
await db.Database.ExecuteSqlRawAsync("""
    CREATE TEMP TABLE recite_docs(account_id text, subject text, deleted_at bigint, payload_json text,
        rev integer, updated_at bigint, PRIMARY KEY(account_id,subject))
    """);
var start = new System.Diagnostics.ProcessStartInfo(args[0])
{
    UseShellExecute = false, RedirectStandardOutput = true,
    StandardOutputEncoding = System.Text.Encoding.UTF8,
    ArgumentList = { "--data-only", "--file=-", args[1] }
};
start.Environment.Remove("RECITE_REHEARSAL_DB");
using var process = System.Diagnostics.Process.Start(start)!;
var output = process.StandardOutput;
const string header = "COPY public.recite_docs (account_id, subject, deleted_at, payload_json, rev, updated_at) FROM stdin;";
while (await output.ReadLineAsync() is { } line)
{
    if (line != header) continue;
    await using var writer = await connection.BeginTextImportAsync("COPY pg_temp.recite_docs FROM STDIN");
    while (await output.ReadLineAsync() is { } row && row != @"\.") await writer.WriteLineAsync(row);
}
await process.WaitForExitAsync();
if (process.ExitCode != 0) throw new InvalidDataException("pg_restore failed");
var accounts = await db.ReciteDocs.IgnoreQueryFilters().Select(d => d.AccountId).Distinct().ToListAsync();
if (accounts.Count == 0) throw new InvalidDataException("No documents");
foreach (var id in accounts)
{
    if (!await ReciteMigration.ImportAsync(db, id) || await ReciteMigration.ImportAsync(db, id))
        throw new InvalidDataException("Unexpected migration state");
}
await using var cmd = new NpgsqlCommand("""
    SELECT w.kind, count(i.id) FROM pg_temp.recite_workspaces w
    LEFT JOIN pg_temp.recite_items i ON i.account_id=w.account_id AND i.workspace_id=w.id
    GROUP BY w.kind
    UNION ALL SELECT 'links', count(*) FROM pg_temp.recite_relations
    UNION ALL SELECT 'pairs total', sum(jsonb_array_length(body_json::jsonb->'pairs'))::bigint FROM pg_temp.recite_items
    """, connection);
await using var reader = await cmd.ExecuteReaderAsync();
while (await reader.ReadAsync()) Console.WriteLine($"{reader[0]} {reader[1]}");
