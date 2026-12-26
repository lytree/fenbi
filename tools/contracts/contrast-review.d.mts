export interface ContrastItem { itemId:string; wordId:string; mode:'choice'|'self-assessment'; correctId:string|null; selectedId:string|null; durationMs:number|null; snapshot:Record<string,unknown> }
export type ContrastPayload = {schemaVersion:1;finishedAt:number;source:'legacy'|'workspace';groupGid:string;contentRev:number;contentHash:string;items:ContrastItem[]} | {schemaVersion:1;deletedAt:number}
export interface ContrastRow {spaceKey:string;gid:string;payload:ContrastPayload}
export interface ContrastDirection {correctId:string;selectedId:string;count:number;latest:{sessionGid:string;itemId:string;finishedAt:number;itemIndex:number;snapshot:Record<string,unknown>}}
export interface ContrastStats {key:{spaceKey:string;source:string;groupGid:string;contentRev:number;contentHash:string};completed:number;objectiveAnswered:number;objectiveCorrect:number;choicesSkipped:number;known:number;unsure:number;objectiveAccuracy:number|null;directions:ContrastDirection[]}
export function contrastSemanticError(payload: ContrastPayload): string|null
export function contrastCompletedItem(item:ContrastItem):boolean
export function contrastCompleted(payload:ContrastPayload):number
export function summarizeContrast(rows:ContrastRow[]):ContrastStats[]
