import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { resourceRoot } from '../scripts/resources.ts';
import { intents } from '../scripts/verify-data.ts';
import type { Trial } from './session.ts';

export function fingerprint(paths=['apps/server/src','packages','scripts/verify-data.ts','package-lock.json']) {
  const hash=createHash('sha256');
  for (const p of paths) {
    const files=p.endsWith('.ts') || p.endsWith('.json') ? [p] :
      readdirSync(p,{recursive:true,encoding:'utf8'}).filter(f=>!f.includes('node_modules') &&
        !f.includes('dist'+sep) && /\.(ts|sql|json)$/.test(f)).map(f=>join(p,f)).sort();
    for (const file of files) hash.update(file.replaceAll('\\','/')).update('\0')
      .update(readFileSync(file,'utf8').replaceAll('\r\n','\n')).update('\0');
  }
  return hash.digest('hex');
}

export function serialize(value:unknown) {
  return JSON.stringify(value,(key,v)=>{
    if (/^(?:token|authorization|confirmation_id|second_token|thoughtSignature|thought|credentials|apiKey|headers|password|private_key|signature|access_token|refresh_token)$/i.test(key)) return;
    if (typeof v!=='string') return v;
    return v.replace(/Bearer\s+\S+|postgres(?:ql)?:\/\/\S+|ya29\.\S+|AIza[\w-]{35}|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,'[redacted]')
      .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/ig,'[id]');
  },2)+'\n';
}
export function save(path:string,value:unknown) {
  const tmp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,serialize(value),{mode:0o600});
  renameSync(tmp,path);
}
export const read=<T>(path:string):T=>JSON.parse(readFileSync(path,'utf8'));
export const root=resolve(process.env.EVAL_OUTPUT || join(resourceRoot,'Reports','Phase6'));
export function directory(run:string) {
  assert(/^[a-z0-9][\w-]{0,79}$/i.test(run),'Use a simple run name');
  const location=join(root,run);
  const rel=relative(process.cwd(),location);
  assert(rel.startsWith('..'+sep) || resolve(rel)===location && !location.startsWith(process.cwd()+sep),
    'Store evidence outside Project');
  return location;
}
export function selectIds(ids?:string) {
  const list=ids===undefined ? intents.map(r=>r.id) : ids.split(',').map(Number);
  assert(list.length && new Set(list).size===list.length && list.every(n=>intents.some(r=>r.id===n)),
    'Expected unique v1 IDs from 1 to 40');
  return list;
}

export function init(dir:string,settings:object,resume:boolean) {
  const file=join(dir,'manifest.json');
  if (resume) {
    const previous=read<{settings:object}>(file);
    assert.deepEqual(previous.settings,settings,'Cannot mix different run settings or source versions');
  } else {
    mkdirSync(resolve(dir,'..'),{recursive:true});
    mkdirSync(dir);
    save(file,{started:new Date().toISOString(),settings});
  }
  mkdirSync(join(dir,'attempts'),{recursive:true});
}
export const attemptPath=(dir:string,id:number,n:number)=>join(dir,'attempts',id+'-'+n+'.json');
export const casePath=(dir:string,id:number)=>join(dir,'attempts',id+'.done.json');
export function attempts(dir:string,id:number) {
  const rows:Trial[]=[];
  for (let n=1;existsSync(attemptPath(dir,id,n));n++) rows.push(read<Trial>(attemptPath(dir,id,n)));
  return rows;
}
export function pending(dir:string,ids:number[]) {
  return ids.filter(id=>!existsSync(casePath(dir,id)));
}
export function transient(t:Trial) {
  return !!(t.problem || t.interrupted || t.turns.some(row=>row.error==='INTERRUPTED' ||
    row.metrics.providerErrors.some(err=>/429|50\d|timeout|unavailable/i.test(err))));
}
