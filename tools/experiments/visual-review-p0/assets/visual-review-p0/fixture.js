/* Original synthetic geometry; no question bank or user data. */
(function(global){
  const scene={
    schemaVersion:1,sceneId:'sample-cube-net-v1',questionGid:'synthetic-cube',questionRev:1,sceneRev:1,
    kind:'cube-net',assetHashes:[],
    faces:[
      {id:'F1',x:0,y:0,parent:null,arrowQuarterTurn:0},
      {id:'F2',x:1,y:0,parent:'F1',arrowQuarterTurn:1},
      {id:'F3',x:0,y:1,parent:'F1',arrowQuarterTurn:2},
      {id:'F4',x:-1,y:0,parent:'F1',arrowQuarterTurn:3},
      {id:'F5',x:0,y:-1,parent:'F1',arrowQuarterTurn:1},
      {id:'F6',x:0,y:2,parent:'F3',arrowQuarterTurn:0},
    ],
  }
  if(typeof module==='object'&&module.exports)module.exports=scene
  else global.FenbiCubeFixture=scene
})(globalThis)
