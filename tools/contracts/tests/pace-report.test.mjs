import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildPaceReport} from '../pace-report.mjs'
const v=JSON.parse(readFileSync(new URL('../study-pace-report-vectors.json',import.meta.url),'utf8'))
for(const c of v.cases) test('M4 pace report: '+c.id,()=>{
 const original=JSON.stringify(v.result), parent=JSON.stringify(c.parent)
 assert.deepEqual(buildPaceReport(v.result,c.parent),c.expected)
 assert.equal(JSON.stringify(v.result),original)
 assert.equal(JSON.stringify(c.parent),parent)
})
test('M4 pace report: result tombstone hides report',()=>assert.equal(buildPaceReport({schemaVersion:1,deletedAt:1798301101000},v.cases[0].parent),null))
test('M4 pace report: untrusted timing cannot be reassigned',()=>{
 const bad=JSON.parse(JSON.stringify(v.result))
 bad.itemTimes[1].questionGid='altered'
 assert.throws(()=>buildPaceReport(bad,v.cases[0].parent))
})
