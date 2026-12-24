import type {Language,Turn} from '@twiggy/contracts/genie';

export function spokenText(text:string,language:Language='en') {
  const hi=language==='hi';
  return text.replace(/\x60{3}[\s\S]*?\x60{3}|\{[^}]*\}|https?:\/\/\S+|(?:Bearer|authorization|confirmation_id|second_token|token|cookie|password)\b[^\n]*/gi,' ')
    .replace(/\b(?:[DR]\d{3,}|[\w-]{24,}|[a-z]+(?:_[a-z]+)+)\b/gi,' ')
    .replace(/[*_#~\x60>|[\]]/g,' ').replace(/(\d)\s*×\s*/g,hi?'$1 प्लेट ':'$1 portions of ')
    .replace(/₹\s*([\d,]+)/g,(_,n:string)=>n.replaceAll(',','')+(hi?' रुपये':' rupees'))
    .replace(/\b(\d+)\s*mins?\b/gi,hi?'$1 मिनट':'$1 minutes').replace(/\s*·\s*/g,', ')
    .replace(/\s+/g,' ').trim().slice(0,600);
}
export function readReply(turn:Turn){
  const dish=turn.choices?.find(c=>c.dish.eligible);
  const extra=dish&&!turn.text.includes(dish.dish.name)&&!turn.order ?
    ' '+dish.dish.name+', '+dish.restaurant.name+', ₹'+dish.dish.price+', '+dish.dish.eta_minutes+' min.':'';
  const venue=dish&&turn.text.includes(dish.dish.name)&&!turn.text.includes(dish.restaurant.name)?' '+dish.restaurant.name+'.':'';
  return spokenText(turn.text+extra+venue,turn.language);
}
export function pickVoice(voices:SpeechSynthesisVoice[],language:Language){
  const target=language==='hi'?'hi-IN':'en-IN';
  const voice=voices.find(v=>v.lang.toLowerCase().replace('_','-')===target.toLowerCase())
    ??voices.find(v=>v.lang.startsWith(target.slice(0,2)))??voices.find(v=>v.default)??voices[0];
  return {voice,target};
}
