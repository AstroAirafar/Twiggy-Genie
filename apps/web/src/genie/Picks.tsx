import {useState} from 'react';
import type {ContextInfo} from '@twiggy/contracts/genie';
import type {Act} from './Cards.tsx';
import {Icon} from './Icons.tsx';
export function Picks({ready,act}:{ready:boolean;act:Act}){
  const [visible,set]=useState(true);
  if(!visible)return null;
  return <div className="context-strip">
    <button disabled={!ready} onClick={()=>act({kind:'message',text:"What should I eat right now based on today's weather?"})}>
      <Icon name="spark"/> Picks for right now <Icon name="arrow"/></button>
    <button aria-label="Dismiss suggestions" onClick={()=>set(false)}><Icon name="close"/></button>
  </div>;
}
export function ContextStrip({info}:{info:ContextInfo}){
  const {weather:w,reported,period,city}=info;
  return <div className="context-strip">
    <span>{city} · {period}{reported?' · You mentioned '+reported+' weather':''}</span>
    {w?<span>{w.temperature}°C · {w.condition} · {new Date(w.at).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Kolkata'})} IST · <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo ↗</a></span>
      :<span>Time &amp; preferences only</span>}
  </div>;
}
