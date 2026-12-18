export type Job = {index:number;run:()=>Promise<string|undefined>};

// Two readers at most. The existing per-turn limit in StepRouter still
// bounds total requests, including failed attempts. Never race desktop actions.
export async function parallelDrafts(jobs:Job[],signal:AbortSignal,stopped:()=>boolean) {
  const rows:string[]=[];
  let cursor=0;
  async function worker() {
    while (cursor<jobs.length && !stopped()) {
      signal.throwIfAborted();
      const job=jobs[cursor++];
      let draft:string|undefined;
      try { draft=await job.run(); } catch { signal.throwIfAborted(); }
      if (draft) rows[job.index]="Paso "+(job.index+1)+" — "+draft;
    }
  }
  await Promise.all(Array.from({length:Math.min(2,jobs.length)},worker));
  signal.throwIfAborted();
  return stopped() ? [] : rows.filter(Boolean);
}

// Only count differences, never inject values copied from a document into
// system instructions. Free-form disagreements belong to the coordinator.
export function discrepancies(drafts:string[]) {
  const seen=new Map<string,string>();
  const conflicts=new Set<string>();
  for (const draft of drafts) {
    for (const match of draft.matchAll(/(?:^|\n)\s*([\p{L}][\p{L}\d _-]{1,50})\s*[:=]\s*([^\n]{1,120})$/gmu)) {
      const key=match[1].trim().toLowerCase(), value=match[2].trim().toLowerCase();
      if (seen.has(key) && seen.get(key)!==value) conflicts.add(key);
      seen.set(key,value);
    }
  }
  return conflicts.size;
}
