import {useEffect,useRef,useState} from 'react';
import type {Language} from '@twiggy/contracts/genie';
import {Icon} from './Icons.tsx';
import {spokenText,pickVoice} from './speech.ts';

interface Recognition {
  lang:string; interimResults:boolean; continuous:boolean;
  start():void; stop():void; abort():void;
  onstart:()=>void; onend:()=>void; onerror:(event:{error:string})=>void;
  onresult:(event:{results:ArrayLike<{isFinal:boolean;0:{transcript:string}}>})=>void;
}
type Browser = Window & {SpeechRecognition?:new()=>Recognition; webkitSpeechRecognition?:new()=>Recognition};
const failures:Record<string,string>={
  'not-allowed':'Microphone permission denied. Allow it in site settings or keep typing.',
  'service-not-allowed':'Speech recognition is disabled in this browser.',
  'audio-capture':'No microphone available. Check the device and retry.',
  'no-speech':'No speech detected. Try again in a quieter place.',
  'language-not-supported':'Try another recognition language.',
  network:'Speech service unavailable. Type or retry when connected.',
  aborted:'Listening interrupted. Try again.',
};
export function useVoice(owner:string,input:string,type:(s:string)=>void) {
  const key='twiggy.voice.'+owner;
  const [auto,setAuto]=useState(()=>{try{return localStorage.getItem(key)==='on';}catch{return false;}});
  const [lang,setLang]=useState('en-IN');
  const [panel,show]=useState(false);
  const [note,info]=useState('');
  const [phase,set]=useState<'idle'|'request'|'listening'|'processing'|'review'>('idle');
  const [playing,play]=useState<number>();
  const [partial,showPartial]=useState('');
  const synth=window.speechSynthesis;
  const speech=useRef<SpeechSynthesisUtterance|null>(null);
  const microphone=useRef<Recognition|null>(null);
  const original=useRef('');
  const timeout=useRef<number>(undefined);
  const alive=useRef(true);
  const browser=window as Browser;
  const Engine=browser.SpeechRecognition??browser.webkitSpeechRecognition;
  const canSpeak=!!synth && typeof SpeechSynthesisUtterance!=='undefined';
  const active=phase==='request'||phase==='listening'||phase==='processing';
  function silence(){
    if(speech.current){speech.current=null;synth?.cancel();}
    play(undefined);
  }
  function reset(message=''){
    const old=microphone.current;
    microphone.current=null;
    clearTimeout(timeout.current);
    try{old?.abort();}catch{ /* The recognition service already stopped. */ }
    silence(); show(false);set('idle');showPartial('');info(message);
  }
  useEffect(()=>{
    alive.current=true;
    const hide=()=>{if(document.hidden)reset();};
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',hide);
    return ()=>{alive.current=false;reset();document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',hide);};
  },[]);
  function speak(index:number,text:string,language:Language='en'){
    if(!alive.current||document.hidden||microphone.current||!text.trim())return;
    silence();
    if(!canSpeak)return info('Speech playback is unavailable. Read the reply below.');
    const clean=spokenText(text,language);
    if(!clean)return;
    try{
      const msg=new SpeechSynthesisUtterance(clean);
      const {voice,target}=pickVoice(synth.getVoices(),language);
      msg.lang=target;
      if(voice)msg.voice=voice;
      msg.rate=0.96;
      msg.onend=()=>{if(speech.current===msg){speech.current=null;play(undefined);}};
      msg.onerror=()=>{if(speech.current===msg){silence();info('Could not play audio. Try replay or check device voices.');}};
      speech.current=msg;
      play(index);synth.speak(msg);
    }catch{silence();info('Speech playback is unavailable.');}
  }
  function start(){
    if(!Engine||microphone.current)return;
    silence();info('');showPartial('');original.current=input;
    try {
      const rec=microphone.current=new Engine();
      rec.interimResults=true; rec.continuous=false; rec.lang=lang;
      let final='';
      const guard=()=>rec===microphone.current;
      rec.onstart=()=>{if(guard())set('listening');};
      rec.onresult=e=>{
        if(!guard())return;
        const rows=Array.from(e.results);
        final=rows.filter(r=>r.isFinal).map(r=>r[0].transcript).join(' ').trim();
        showPartial(rows.map(r=>r[0].transcript).join(' '));
      };
      rec.onerror=e=>{if(guard())reset(failures[e.error]??'Recognition failed. Type or try again.');};
      rec.onend=()=>{
        if(!guard())return;
        microphone.current=null; clearTimeout(timeout.current);showPartial('');show(false);
        if(!final){set('idle');return info(failures['no-speech']!);}
        type(final.slice(0,4000));set('review');
      };
      set('request');
      timeout.current=window.setTimeout(()=>reset('Listening timed out. Try again.'),45000);
      rec.start();
    }catch{reset('Microphone unavailable. Check site permissions and retry.');}
  }
  const mic=<button type="button" className="voice-trigger" aria-label="Voice input" aria-expanded={panel}
    onClick={()=>{if(panel)reset('Cancelled.');else{silence();info('');show(true);}}}><Icon name="mic"/></button>;
  const controls=<div className="voice-controls">
    {panel&&<div className="voice-box">
      <span role="status">{!Engine?'Speech recognition unsupported. You can still type.':
        phase==='request'?'Requesting microphone access…':phase==='processing'?'Processing speech…':phase==='listening'?
        <><i className="pulse"/> Listening… {partial}</>:'Your browser may send audio to its speech service. Review the text before sending.'}</span>
      {Engine&&!active&&<>
        <select aria-label="Speech language" value={lang} onChange={e=>setLang(e.target.value)}>
          <option value="en-IN">English (India)</option><option value="hi-IN">हिन्दी · Hinglish</option>
        </select>
        <button type="button" onClick={start}>Start listening</button>
      </>}
      {active&&<button type="button" disabled={phase!=='listening'} onClick={()=>{
        set('processing');try{microphone.current?.stop();}catch{reset('Listening interrupted.');}
      }}>Stop listening</button>}
      <button type="button" onClick={()=>reset('Cancelled.')}>Cancel</button>
    </div>}
    {!panel&&phase==='review'&&<div className="voice-box"><span>Review or edit, then send</span>
      <button type="button" onClick={()=>{type(original.current);reset();}}>Discard</button></div>}
    {note&&<div role="status" className="voice-box"><span>{note}</span><button type="button" onClick={()=>info('')}>Dismiss</button></div>}
  </div>;
  const toggle=<button type="button" className="voice-auto" aria-label="Automatic spoken replies" aria-pressed={auto}
    onClick={()=>{
      if(!canSpeak)return info('Speech playback unavailable on this device.');
      if(auto)silence();
      setAuto(!auto);try{localStorage.setItem(key,auto?'off':'on');}catch{ /* In-memory preference only. */ }
    }}><Icon name="sound"/>{auto?'Voice on':'Voice off'}</button>;
  const replay=(i:number,text:string,l?:Language)=><button type="button" className="read-reply" disabled={active}
    aria-label={playing===i?'Stop speaking':'Read response aloud'} onClick={()=>playing===i?silence():speak(i,text,l)}>
    <Icon name={playing===i?'stop':'sound'}/>{playing===i?'Stop':'Listen'}</button>;
  return {mic,controls,toggle,replay,speak,reset,active,auto,playing,silence};
}
