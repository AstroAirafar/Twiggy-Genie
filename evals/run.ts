import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { testDatabase } from '../tests/database.ts';
import { readConfig, modelId } from '../apps/server/src/config.ts';
import { intents } from '../scripts/verify-data.ts';
import { validateSamples } from './catalog.ts';
import { worker, type Trial } from './session.ts';
import { attempts, attemptPath, casePath, directory, fingerprint, init, pending, read, save, selectIds, transient } from './store.ts';

async function run() {
  const {values}=parseArgs({options:{run:{type:'string'},resume:{type:'boolean'},ids:{type:'string'},jobs:{type:'string'}}});
  if(values.resume) assert(values.run,'Specify --run to resume');
  const name=values.run ?? 'live-'+Date.now();
  const dir=directory(name);
  const prev=values.resume ? read<{settings:{ids:number[];jobs:number}}>(join(dir,'manifest.json')).settings : undefined;
  const ids=values.ids ? selectIds(values.ids) : prev?.ids ?? selectIds();
  const jobs=Number(values.jobs ?? prev?.jobs ?? Math.min(2,ids.length));
  assert(Number.isInteger(jobs) && jobs>0 && jobs<=ids.length,'Invalid worker count');
  const env=process.env;
  assert(env.GOOGLE_CLOUD_PROJECT && env.GOOGLE_CLOUD_LOCATION && env.GOOGLE_GENAI_USE_VERTEXAI==='true',
    'Configure Vertex with ADC and the project and location environment variables');
  const source=validateSamples(intents);
  const settings={ids,jobs,model:modelId(env),location:env.GOOGLE_CLOUD_LOCATION,provider:'Vertex AI',
    application:fingerprint(),runner:fingerprint(['evals/run.ts','evals/catalog.ts','evals/session.ts','evals/store.ts']),
    node:process.version,orderStepMs:60000,transientRetries:1};
  init(dir,settings,!!values.resume);
  const queue=pending(dir,ids);
  console.log(name,settings.model,settings.application,queue.length,'pending');
  if (!queue.length) return;
  let stopping=false;
  const stop=()=>{stopping=true;};
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  const local=testDatabase(readConfig(env).DATABASE_URL);
  async function processNext() {
    const runner=await worker(local.db);
    try {
      while (!stopping && queue.length) {
        const id=queue.shift()!;
        const sample=source[id-1]!;
        const history=attempts(dir,id);
        let t=history.at(-1);
        for (;;) {
          if (t && !t.interrupted && (!transient(t) || history.filter(x=>!x.interrupted).length>=2)) break;
          if (t) await delay(1500);
          const trial:Trial={sample,started:new Date().toISOString(),attempt:history.length+1,turns:[],interrupted:true};
          const checkpoint=()=>save(attemptPath(dir,id,trial.attempt),trial);
          checkpoint();
          await runner.play(trial,checkpoint);
          delete trial.interrupted;
          checkpoint();
          t=trial;
          history.push(t);
          console.log('case',id,'attempt',t.attempt,t.problem ?? t.turns.map(x=>
            [x.error ?? 'ok',x.metrics.modelCalls,x.metrics.total,x.traces.length,x.elapsedMs].join('/')).join(' '));
        }
        save(casePath(dir,id),{attempt:t.attempt});
      }
    } finally {runner.close();}
  }
  try {
    await local.prepare();
    const results=await Promise.allSettled(Array.from({length:jobs},()=>processNext()));
    for (const entry of results) if (entry.status==='rejected') throw entry.reason;
    console.log('Remaining IDs',pending(dir,ids));
  } finally {
    await local.dispose();
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }
}
run().catch(error=>{
  const message=error instanceof Error && ['AssertionError','TypeError'].includes(error.name)
    ? error.message.split('\n')[0]?.slice(0,120) : error?.code ?? 'check configuration and run folder';
  console.error('Evaluation stopped',message);
  process.exitCode=1;
});
