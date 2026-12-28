/** G5 bounded unit-voxel geometry. Real occupancy only; no image interpretation or automatic solution. */
export type Cell=[number,number,number]
export type Axis='x'|'y'|'z'
export type Piece={id:string;cells:Cell[];quarterTurns:0|1|2|3;offset:Cell}
const key=(c:Cell)=>c.join(',')
function cell(v:unknown):v is Cell{return Array.isArray(v)&&v.length===3&&v.every(n=>typeof n==='number'&&Number.isInteger(n)&&Math.abs(n)<=8)}
function occupancy(raw:unknown):Cell[]|null{
 if(!Array.isArray(raw)||raw.length<1||raw.length>64||!raw.every(cell)||new Set(raw.map(key)).size!==raw.length)return null
 return raw.map(c=>[...c] as Cell)
}
const adj=(a:Cell,b:Cell)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2])===1
function connected(cells:Cell[]):boolean{
 const seen=new Set([key(cells[0]!)]),queue=[cells[0]!]
 while(queue.length){const head=queue.shift()!;for(const c of cells)if(!seen.has(key(c))&&adj(c,head)){seen.add(key(c));queue.push(c)}}
 return seen.size===cells.length
}
/** Half-integer plane cuts only interior of cells, eliminating ambiguous shared-face boundary cuts. */
export function orthogonalSection(raw:unknown,axis:Axis,height:number):{tiles:[number,number][];area:number;perimeter:number}|null{
 const cells=occupancy(raw),i=['x','y','z'].indexOf(axis)
 if(!cells||i<0||!Number.isFinite(height)||height*2%2===0||!Number.isInteger(height*2)||Math.abs(height)>8.5)return null
 const tiles=cells.filter(c=>c[i]!<height&&c[i]!+1>height).map(c=>c.filter((_,j)=>j!==i) as [number,number])
 const points=new Set(tiles.map(t=>t.join(',')));let perimeter=0
 for(const [x,y] of tiles)for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]] as [number,number][])if(!points.has([x+dx,y+dy].join(',')))perimeter++
 return {tiles,area:tiles.length,perimeter}
}
function transformed(c:Cell,p:Piece):Cell{
 let [x,y,z]=c
 for(let i=0;i<p.quarterTurns;i++)[x,y]=[-y,x]
 return [x+p.offset[0],y+p.offset[1],z+p.offset[2]]
}
/** Explicit authored placement; no searching for answers. Reject overlaps, holes and pieces disconnected at source. */
export function validateAssembly(target:unknown,pieces:unknown):{valid:boolean;code:string;cells:Cell[]}{
 const fail=(code:string)=>({valid:false,code,cells:[]})
 const desired=occupancy(target)
 if(!desired||!connected(desired)||!Array.isArray(pieces)||pieces.length<1||pieces.length>8)return fail('TARGET_OR_PIECES')
 const ids=new Set<string>(),seen=new Set<string>(),output:Cell[]=[]
 for(const raw of pieces){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==4||!['id','cells','quarterTurns','offset'].every(k=>Object.prototype.hasOwnProperty.call(raw,k)))return fail('FIELDS')
  const p=raw as Piece,source=occupancy(p.cells)
  if(typeof p.id!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(p.id)||ids.has(p.id)||!source||!connected(source)||!cell(p.offset)||!Number.isInteger(p.quarterTurns)||p.quarterTurns<0||p.quarterTurns>3)return fail('PIECE')
  ids.add(p.id)
  if(output.length+source.length>64)return fail('BUDGET')
  for(const c of source){const moved=transformed(c,p),k=key(moved);if(!cell(moved))return fail('BOUNDS');if(seen.has(k))return fail('OVERLAP');seen.add(k);output.push(moved)}
 }
 const targetKeys=new Set(desired.map(key))
 if(seen.size!==targetKeys.size||output.some(c=>!targetKeys.has(key(c))))return fail('DOES_NOT_MATCH')
 return {valid:true,code:'OK',cells:output}
}