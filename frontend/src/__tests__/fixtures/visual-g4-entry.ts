import '../../styles.scss'
import '../../features/learning/learning.scss'
import '../../features/learning/learning-redesign.scss'
import {visualMeshQuestionFingerprint} from '../../features/learning/visual-mesh-review'
import { createApp, h } from 'vue'
import LearningReport from '../../components/learning/LearningReport'
import {learningApi} from '../../features/learning/learning-api'
import {bindCurrentService,saveServerSession} from '../../shared/api/server-api'
bindCurrentService();saveServerSession({baseUrl:location.origin,identifier:'synthetic',token:'synthetic-testing-only',expiresAt:Date.now()+300000})
import type {LearningRecord,LearningAnswer} from '../../features/learning/learning-model'
// Synthetic original PNGs, generated in memory; no user data.
function png(a:number[],b:number[]){const c=document.createElement('canvas');c.width=320;c.height=180;const g=c.getContext('2d')!;const image=g.createImageData(320,180);for(let i=0;i<320*180;i++){const c=i%320<160?a:b;image.data.set([...c,255],i*4)}g.putImageData(image,0,0);return c.toDataURL()}
const images=[png([204,17,17],[17,34,204]),png([17,153,68],[229,195,17])]
const record:LearningRecord={
 gid:'g4-record',clientSessionId:'g4-session',paperGid:'g4-paper',paperName:'G4 合成原图记录',name:'G4 测试',mode:'exam',status:'done',scope:'paper',gradingStatus:'complete',
 gradingSource:'server_auto',gradingVersion:'v1',gradedAt:2,startedAt:1,submittedAt:2,durationSec:10,
 score:2,fullScore:4,correctRate:.5,rev:1,updatedAt:2,contentFingerprint:'c'.repeat(64),answers:[],
}
function answer(i:number,hasSnapshot:boolean):LearningAnswer{
 return {gid:'g4-q-'+i,position:i,no:i+1,type:'single',subject:'图形推理',stem:'合成图形推理\n'+images.map((p,j)=>'![图'+(j+1)+']('+p+')').join('\n'),material:'',options:[{key:'A',text:'甲'},{key:'B',text:'乙'}],answer:'A',analysis:'合成解析',knowledge:'',note:'',userAnswer:i?'B':'A',correct:i===0,partial:false,pending:false,pendingReview:false,reviewStatus:'graded',earned:i?0:2,full:2,rev:1,gradingSource:'server_auto',gradingVersion:'v1',gradedAt:2,comment:'',rubric:[],hasSnapshot,snapshotFingerprint:'',snapshotSourceQuestionRev:hasSnapshot?3:undefined}
}
record.answers=[answer(0,true),answer(1,false)]
record.answers[0].snapshotFingerprint=visualMeshQuestionFingerprint(record.answers[0])!
learningApi.record=async()=>record
learningApi.recordByNumericId=async()=>record
learningApi.serverMode=()=>false
const host=window as typeof window & {g4Fixture?:{before:string;current:()=>string}}
host.g4Fixture={before:JSON.stringify(record),current:()=>JSON.stringify(record)}
createApp({render:()=>h(LearningReport,{initialGid:record.gid,onBack:()=>{},onPractice:()=>{}})}).mount('#app')
