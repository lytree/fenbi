export interface ReplayItem {itemId?: string; originItemId?: string|null; input:string|null; correct:boolean|null; durationMs:number|null; targetMs:number|null}
export type ReplayState='skipped'|'unknown'|'pending'|'met'
export function answered(x:ReplayItem):boolean
export function graded(x:ReplayItem):boolean
export function timed(x:ReplayItem):boolean
export function overTarget(x:ReplayItem):boolean
export function replayState(x:ReplayItem):ReplayState
export function replayStats(items:ReplayItem[]):{answered:number;graded:number;correct:number;timed:number;over:number;replayIndices:number[]}
export function replayRoots<T extends ReplayItem & {itemId:string}>(rows:{gid:string;payload:{finishedAt:number;sourceGid?:string|null;items:T[]}|{deletedAt:number}}[]):{rootKey:string;rootGid:string;rootItem:T;latest:T;latestGid:string;latestAt:number;latestIndex:number;attempts:number;needsReplay:boolean;state:ReplayState}[]
