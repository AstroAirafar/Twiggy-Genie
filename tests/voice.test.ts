import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spokenText,pickVoice} from '../apps/web/src/genie/speech.ts';
import {parseWords} from '../apps/server/src/genie/language.ts';
test('pronounce quantities, rupees, ETA and Hindi while omitting tool data and links',()=>{
  assert.equal(spokenText('**2 × Dosa** · ₹2,010 · 30 min'), '2 portions of Dosa, 2010 rupees, 30 minutes');
  assert.equal(spokenText('₹400 · 10 min','hi'),'400 रुपये, 10 मिनट');
  assert.equal(spokenText('D0004 {"data":1} https://example.test token hidden'),'');
});
test('prefer appropriate local voices with missing and delayed voice list',()=>{
  const voices=[{lang:'en-US',default:true},{lang:'hi-IN'},{lang:'en_IN'}] as SpeechSynthesisVoice[];
  assert.equal(pickVoice(voices,'hi').voice,voices[1]);
  assert.equal(pickVoice(voices,'mix').voice,voices[2]);
  assert.equal(pickVoice([],'en').voice,undefined);
});
test('spoken numbers and approval remain distinct from a changed request',()=>{
  assert.match(parseWords('two plates under three hundred rupees').canonical,/300/);
  assert.equal(parseWords('दो प्लेट पनीर बिरयानी').quantity,2);
  assert.equal(parseWords('हाँ, लेकिन दो प्लेट कर दो').approve,false);
});
