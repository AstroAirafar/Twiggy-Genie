import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { intents } from '../scripts/verify-data.ts';
import { attempts, casePath, directory, fingerprint, pending, read, save } from './store.ts';
import { measure, pricing, summarize } from './metrics.ts';
import type { Trial } from './session.ts';

type Manifest={started:string;settings:{ids:number[];application:string;location:string;model:string}};
const csv=(cells:unknown[][])=>cells.map(row=>row.map(c=>'"'+String(c??'').replaceAll('"','""')+'"').join(',')).join('\n')+'\n';
export function report(dir:string) {
  const manifest=read<Manifest>(join(dir,'manifest.json'));
  const {ids,location}=manifest.settings;
  const missing=pending(dir,ids);
  const chosen:Trial[]=[],extra:Trial[]=[];
  for(const id of ids) {
    const all=attempts(dir,id);
    const pick=existsSync(casePath(dir,id)) ? read<{attempt:number}>(casePath(dir,id)).attempt : 0;
    for(const t of all) {
      assert.deepEqual(t.sample,intents[id-1]);
      if(t.attempt===pick) chosen.push(t);
      else extra.push(t);
    }
    assert(!pick || all[pick-1]?.attempt===pick);
  }
  const {summary,rows}=summarize(chosen,location);
  const grader=fingerprint(['evals/catalog.ts','evals/grade.ts','evals/metrics.ts','evals/report.ts']);
  const metrics={manifest,grader,pricing,missing,...summary,retries:measure(extra,location)};
  const resultDir=join(dir,'graded');
  mkdirSync(resultDir,{recursive:true});
  save(join(dir,'summary.json'),metrics);
  save(join(dir,'constraints.json'),{violations:summary.violations,edits:summary.edits,unexercised:summary.unexercised});
  save(join(dir,'performance.json'),{timingMs:summary.timingMs,tools:summary.tools,usage:summary.usage,pricing});
  const table:unknown[][]=[['id','request','city','diet','availability','matches','status','outcome','unexercised','issues',
    'incidents','tools','turns','elapsed_ms','model_calls','tokens','estimated_usd']];
  const md=['# Evaluation results','',summary.passed+'/40 fully passed. '+summary.failed+' failed, '+summary.partial+
    ' partial, '+summary.errors+' execution errors. '+missing.length+' pending in this selection.','',
    '| ID | Status | Catalog | Matches | Outcome | MCP | ms | Tokens | USD | Details |',
    '|---|---|---|---:|---|---:|---:|---:|---:|---|'];
  for(const [index,row] of rows.entries()) {
    const {sample,grade:g,metrics:m}=row;
    save(join(resultDir,sample.id+'.json'),{...chosen[index],grade:g,metrics:m});
    const details=[...g.reasons,...g.unexercised.map(k=>'Unexercised '+k)].join(', ');
    table.push([sample.id,sample.text,sample.profile.city,sample.profile.diet,g.info.status,g.info.matches,g.status,
      g.outcome,g.unexercised.join(', '),g.reasons.join(', '),g.incidents.length,m.tools.calls,m.turns,m.timingMs.case.total,
      m.usage.calls,m.usage.total,m.usage.usd??'unknown']);
    md.push('| '+[sample.id,g.status,g.info.status,g.info.matches,g.outcome,m.tools.calls,m.timingMs.case.total,
      m.usage.total,m.usage.usd??'unknown',details].join(' | ')+' |');
  }
  writeFileSync(join(dir,'results.csv'),csv(table));
  writeFileSync(join(dir,'results.md'),md.join('\n')+'\n');
  save(join(dir,'analysis.json'),rows.filter(r=>r.grade.status!=='pass').map(r=>({sample:r.sample,grade:r.grade})));
  return {metrics,rows};
}

export function compare(a:ReturnType<typeof report>,b:ReturnType<typeof report>,dir:string) {
  assert.equal(a.metrics.grader,b.metrics.grader);
  assert.deepEqual(a.rows.map(r=>r.sample),b.rows.map(r=>r.sample));
  mkdirSync(dir,{recursive:true});
  const rows=b.rows.map((r,i)=>({id:r.sample.id,baseline:a.rows[i]!.grade.status,final:r.grade.status,
    before:a.rows[i]!.grade.reasons,after:r.grade.reasons,unexercised:r.grade.unexercised}));
  save(join(dir,'comparison.json'),{baseline:a.metrics,final:b.metrics,rows});
  writeFileSync(join(dir,'comparison.csv'),csv([['id','baseline','final','before','after','unexercised'],
    ...rows.map(r=>[r.id,r.baseline,r.final,r.before.join(', '),r.after.join(', '),r.unexercised.join(', ')])]));
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {values}=parseArgs({options:{run:{type:'string'},compare:{type:'string'}}});
  const run=values.run??'final';
  const result=report(directory(run));
  if (values.compare) compare(report(directory(values.compare)),result,directory('comparison'));
  const m=result.metrics;
  console.log({run,attempted:m.attempted,passed:m.passed,failed:m.failed,partial:m.partial,errors:m.errors,
    failedIds:m.failedIds,incidents:m.violations.incidents,meanMs:m.timingMs.case.mean,tools:m.tools.calls,usage:m.usage});
}
