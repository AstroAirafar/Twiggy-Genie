// Opt-in real browser speech services. Only synthetic audio is exposed to the test browser.
import {chromium} from '@playwright/test';
import {resolve} from 'node:path';
import {statSync} from 'node:fs';
const wav=process.env.SPEECH_FIXTURE;
if(!wav||statSync(wav).size<1024)throw Error('Provide a synthetic WAV in SPEECH_FIXTURE');
const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chromium',
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+resolve(wav)]});
try{
  const p=await browser.newPage();
  await p.goto('http://127.0.0.1:4173/');
  await p.waitForTimeout(1000);
  const synthesis=await p.evaluate(async()=>{
    if(!window.speechSynthesis)return 'unsupported';
    const voices=speechSynthesis.getVoices();
    const speak=(lang:string,text:string)=>new Promise<string>(done=>{
      const s=new SpeechSynthesisUtterance(text);
      s.lang=lang;
      s.onend=()=>done('ended');
      s.onerror=e=>done(e.error);
      setTimeout(()=>done('timeout'),12000);
      speechSynthesis.speak(s);
    });
    return {voices:voices.length,hindi:voices.some(v=>v.lang.startsWith('hi')),
      englishEvent:await speak('en-IN','Two plates of dosa for three hundred rupees.'),hindiEvent:await speak('hi-IN','दो प्लेट डोसा।')};
  });
  console.log('Browser synthesis events',synthesis);
  const result=await p.evaluate(async()=>{
    const start=performance.now();
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    const capture=stream.getAudioTracks()[0]?.readyState;
    const ctx=new AudioContext();
    const receiver=ctx.createMediaStreamSource(stream);
    const analyse=ctx.createAnalyser();receiver.connect(analyse);
    const samples=new Float32Array(analyse.fftSize);
    let peak=0;
    for(let i=0;i<15;i++){
      await new Promise(done=>setTimeout(done,80));
      analyse.getFloatTimeDomainData(samples);
      peak=Math.max(peak,...samples);
    }
    stream.getTracks().forEach(t=>t.stop());
    await ctx.close();
    const Ctor=(window as any).SpeechRecognition??(window as any).webkitSpeechRecognition;
    if(!Ctor)return {capture,outcome:'unsupported'};
    const r=new Ctor();
    r.lang='en-IN';
    const outcome=await new Promise<string>(done=>{
      r.onerror=(e:{error:string})=>done(e.error);
      r.onresult=(e:any)=>done(/dosa|vegetarian/i.test(e.results[0][0].transcript)?'matched':'other transcript');
      r.onend=()=>done('ended without transcript');
      setTimeout(()=>{done('timeout');r.abort();},18000);
      r.start();
    });
    return {capture,peak,outcome,elapsedMs:Math.round(performance.now()-start)};
  });
  console.log('Synthetic audio input',result);
}finally{await browser.close();}
