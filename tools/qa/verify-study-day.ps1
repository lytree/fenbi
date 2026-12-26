param(
    [Parameter(Mandatory)][uri]$BaseUrl,
    [Parameter(Mandatory)][string]$ExpectedPlanName,
    [Parameter(Mandatory)][int]$ExpectedPlanRev,
    [Parameter(Mandatory)][int]$Exam,
    [Parameter(Mandatory)][int]$Redo,
    [int]$Calc = -1,
    [int]$ExpectedActive = -1,
    [int]$ExpectedDone = -1
)
$ErrorActionPreference = 'Stop'
if (!$BaseUrl.IsLoopback -or $BaseUrl.Port -lt 18800 -or $BaseUrl.Port -gt 19999 -or
    $BaseUrl.Scheme -notin @('http','https') -or $BaseUrl.AbsolutePath -ne '/' -or
    $BaseUrl.Query -or $BaseUrl.Fragment -or $BaseUrl.UserInfo) {
    throw 'Only explicitly isolated loopback QA origins on ports 18800–19999 are accepted.'
}
$token = $env:FENBI_STUDY_QA_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) { throw 'Set FENBI_STUDY_QA_TOKEN to a synthetic test account token.' }
$origin = $BaseUrl.GetLeftPart([UriPartial]::Authority)
$headers = @{Authorization = "Bearer $token"}
function Get-Json([string]$Path) { Invoke-RestMethod -Uri ($origin + $Path) -Headers $headers }
function Check([bool]$Ok,[string]$Label) { if (!$Ok) {throw "FAIL: $Label"} }
function Read-Changes([string]$Query) {
    $cursor = '0'
    $seen = [Collections.Generic.HashSet[string]]::new()
    $changes = [Collections.Generic.List[object]]::new()
    do {
        $response = Get-Json ("/v1/sync/changes?expand=true&limit=200&cursor=$cursor" + $Query)
        foreach ($row in $response.changes) {
            Check ($seen.Add([string]$row.seq)) 'duplicate change sequence'
            $changes.Add($row)
        }
        if ($response.hasMore) { Check ($response.nextCursor -ne $cursor) 'page cursor did not advance' }
        $cursor = [string]$response.nextCursor
    } while ($response.hasMore)
    return ,$changes.ToArray()
}
$health = Get-Json '/healthz'
Check $health.ok 'health'
$cap = (Get-Json '/v1/sync/status').studyFeatures
Check ($cap.scope -eq 'study-v1' -and $cap.entityFilter -eq $true -and
    1 -in $cap.entityVersions.study_plan) 'M2 capability'
if ($Calc -ge 0) {Check ($cap.calcReplay -eq $true) 'M3 calcReplay capability'}
$day = (Get-Json '/v1/study/days').days[0]
Check ($day.plan.payload.examName -eq $ExpectedPlanName -and $day.planRev -eq $ExpectedPlanRev) 'plan name/revision'
Check ($day.counts.exam -eq $Exam -and $day.counts.redo -eq $Redo) 'exam/redo reconciliation'
if ($Calc -ge 0) {Check ($day.counts.calc -eq $Calc) 'calculation reconciliation'}
if ($ExpectedActive -ge 0) {Check ($day.active -eq $ExpectedActive) 'active tasks'}
if ($ExpectedDone -ge 0) {Check ($day.done -eq $ExpectedDone) 'completed tasks'}
$legacy = Read-Changes '&scope=study-v1'
$plans = Read-Changes '&scope=study-v1&entity=study_plan'
$ordinary = Read-Changes ''
Check (@($legacy | Where-Object {$_.entity -ne 'calc_session'}).Count -eq 0) 'unfiltered M1 stream includes new entity'
Check (@($plans | Where-Object {$_.entity -ne 'study_plan'}).Count -eq 0) 'M2 plan stream includes non-plan entity'
Check (@($ordinary | Where-Object {$_.entity -in $cap.entities}).Count -eq 0) 'ordinary stream includes study entity'
Check (@($plans | Where-Object {$_.gid -eq $day.plan.gid -and $_.rev -eq $day.planRev}).Count -eq 1) 'expected plan revision is present exactly once'
# No credentials or private learning record content in output.
[ordered]@{
    ok=$true;day=$day.day;planRev=$day.planRev;counts=$day.counts;active=$day.active;done=$day.done
    legacyCalcChanges=$legacy.Count;planChanges=$plans.Count;ordinaryStudyChanges=0
} | ConvertTo-Json -Depth 4
