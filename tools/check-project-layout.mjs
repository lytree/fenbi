#!/usr/bin/env node
// Check stable repository entry points, feature boundaries, and active Markdown links.
// Historical design captures, .trae evidence and changelog entries are excluded by design.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const required = [
  'README.md','QBank.slnx','global.json','settings.gradle.kts','app/README.md', 'app/src/main/java/com/lytree/qbank/data/db/QBankDb.kt',
  'app/src/main/java/com/lytree/qbank/data/recite/ReciteRepository.kt',
  'src/README.md','src/QBank.Server/Program.cs','src/QBank.Web/WebClientApp.cs','src/QBank.Client/ClientEndpointCatalog.cs',
  'src/QBank.Server/Http/EditorEndpointCatalog.cs','src/QBank.Server.Core/Data/QBankDbContext.cs',
  'frontend/src/main.tsx','frontend/src/client-main.tsx','frontend/src/features/annotation/AnnotationWorkbench.tsx',
  'frontend/src/features/learning/learning-api.ts','frontend/src/features/learning/offline-sync.ts','frontend/src/features/exam/exam-draft.ts',
  'frontend/src/features/editor/server-edit.ts','frontend/src/features/lesson/lesson-player.ts','frontend/src/features/workspace/workspaces.ts',
  'frontend/src/components/learning/LearningApp.tsx','frontend/src/components/lesson/LessonPlayer.tsx',
  'frontend/src/components/editor/FocusedQuestionEditor.tsx','frontend/src/components/workspace/WorkspacePage.tsx','frontend/src/shared/api/server-api.ts','frontend/src/shared/render/qview.ts','frontend/src/shared/README.md','app/src/main/java/com/lytree/qbank/ui/exam/QuestionCardBinder.kt','app/src/main/java/com/lytree/qbank/ui/widget/FbTitleBar.kt','app/src/main/java/com/lytree/qbank/ui/ExamActivity.kt',
  'tools/contracts/package.json','tests/QBank.Server.ContractTests/QBank.Server.ContractTests.csproj', 'docs/README.md','docs/07-代码结构.md','docs/34-分支与模块维护.md',
]
const teaching = existsSync(join(root,'frontend/src/features/teaching/portal.tsx'))
if(teaching) required.push('docs/teaching/README.md','src/QBank.Server/Endpoints/Teaching/ManagementEndpoints.cs','src/QBank.Server.Core/Http/TeachingAccess.cs','src/QBank.Server/Http/TeachingAccessMiddleware.cs')
const errors=[]
const componentRoot=join(root,'frontend/src/components')
for(const entry of readdirSync(componentRoot,{withFileTypes:true})) if(entry.isFile()&&/\.(ts|tsx|css|scss)$/.test(entry.name))errors.push('Ungrouped UI component: '+entry.name)
const androidUi=join(root,'app/src/main/java/com/lytree/qbank/ui')
for(const entry of readdirSync(androidUi,{withFileTypes:true})) if(entry.isFile()&&entry.name.endsWith('.kt')&&!entry.name.endsWith('Activity.kt'))errors.push('Ungrouped Android UI helper: '+entry.name)
for(const f of required) if(!existsSync(join(root,f))) errors.push('Missing entry: '+f)
for(const old of ['server/QBank.Server.csproj','tools/webeditor/package.json','frontend/src/learning-api.ts','frontend/src/offline-sync.ts','frontend/src/annotation-model.ts','frontend/src/server-edit.ts','frontend/src/portal.tsx']) if(existsSync(join(root,old))) errors.push('Legacy source path: '+old)
const kotlinBase=join(root,'app/src/main/java')
function checkKotlinPackage(dir){for(const entry of readdirSync(dir,{withFileTypes:true})){const p=join(dir,entry.name);if(entry.isDirectory())checkKotlinPackage(p);else if(entry.isFile()&&entry.name.endsWith('.kt')){const expected=relative(kotlinBase,dir).split(/[\\/]/).join('.');const declared=readFileSync(p,'utf8').match(/^package\s+([\w.]+)/m)?.[1];if(expected!==declared)errors.push('Kotlin package/path mismatch: '+relative(root,p)+' ('+declared+' != '+expected+')')}}}
checkKotlinPackage(kotlinBase)
const webRoot=join(root,'frontend/src')
const stableRootFiles=new Set(['App.tsx','main.tsx','client-main.tsx','store.ts','types.ts','styles.scss','node-shim.d.ts'])
for(const entry of readdirSync(webRoot,{withFileTypes:true}))if(entry.isFile()&&/\.(ts|tsx|css|scss)$/.test(entry.name)&&!stableRootFiles.has(entry.name))errors.push('Ungrouped Web source: '+entry.name)
const solution=readFileSync(join(root,'QBank.slnx'),'utf8')
for(const m of solution.matchAll(/<Project\s+Path="([^"]+)"/g)) if(!existsSync(join(root,m[1]))) errors.push('Solution project missing: '+m[1])
const history=new Set(['03-试卷包.md','12-局域网编辑器.md','15-政治与导图重设计.md','16-导图渲染选型.md','27-目录结构调整规划.md','31-V3.1三端重构实施记录.md','32-主观题AI批改实施记录.md','33-1.10.0审计整改第一轮.md','fenbi-exam-ui-research.md'])
const docs=['README.md','app/README.md','src/README.md','frontend/README.md','tools/README.md','tests/README.md','frontend/src/features/README.md','frontend/src/components/README.md','frontend/src/shared/README.md','.trae/README.md',...readdirSync(join(root,'docs')).filter(n=>n.endsWith('.md')&&!history.has(n)).map(n=>'docs/'+n)]
if(teaching) docs.push('docs/teaching/README.md')
for(const f of docs){if(!existsSync(join(root,f))) {errors.push('Guide missing: '+f);continue;}const s=readFileSync(join(root,f),'utf8').replace(/^ {0,3}(```+|~~~+)[\s\S]*?^ {0,3}\1[^\n]*$/gm,'').replace(/(`+)[^\r\n]*?\1/g,''); for(const m of s.matchAll(/\]\(([^)\r\n]+)\)/g)){ let raw=m[1].trim().replace(/^<|>$/g,''); if(/^[a-z][a-z0-9+.-]*:/i.test(raw)||raw.startsWith('#')||raw.startsWith('//'))continue; raw=raw.split('#')[0];if(!raw)continue;try{raw=decodeURIComponent(raw)}catch{};const target=resolve(root,dirname(f),raw);if(!existsSync(target))errors.push(f+' -> '+raw);}}
if(errors.length){console.error(errors.join('\n'));process.exitCode=1}else console.log(`Project layout OK (${teaching?'V2 teaching':'V1 personal'}); ${docs.length} active Markdown files checked.`)
