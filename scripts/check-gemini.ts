import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { GoogleGenAI } from '@google/genai';
import { modelId } from '../apps/server/src/config.ts';

const model = modelId(process.env);

async function checkPing(ai: GoogleGenAI) {
  const stream = await ai.models.generateContentStream({
    model,
    contents: 'Call ping exactly once to check the connection.',
    config: {
      tools: [{ functionDeclarations: [{ name: 'ping', description: 'Test the connection.' }] }],
    },
  });
  let called = false;
  for await (const chunk of stream) {
    if (chunk.functionCalls?.some(call => call.name === 'ping')) called = true;
  }
  assert(called, 'The response did not contain the expected ping function call');
}

// Exercise actual SDK serialization and stream decoding against a local fixture.
async function offlineProbe() {
  let sentTool = false;
  const fixture = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    sentTool = JSON.parse(body).tools?.[0]?.functionDeclarations?.[0]?.name === 'ping';
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const part = { functionCall: { name: 'ping', args: {} } };
    const payload = { candidates: [{ content: { role: 'model', parts: [part] } }] };
    res.end('data: ' + JSON.stringify(payload) + '\n\n');
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  try {
    const address = fixture.address();
    assert(address && typeof address !== 'string');
    await checkPing(new GoogleGenAI({
      apiKey: 'offline-fixture',
      httpOptions: { baseUrl: 'http://127.0.0.1:' + address.port },
    }));
    assert(sentTool);
    console.log('Offline SDK test passed: tool declaration and simulated streamed function call.');
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
}

if (process.argv.includes('--live')) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Set GEMINI_API_KEY before using --live');
  try {
    await checkPing(new GoogleGenAI({ apiKey }));
    console.log('Gemini returned a streamed ping call for ' + model);
  } catch {
    console.error('Live probe failed. Check model access, key, quota and streaming support.');
    process.exitCode = 1;
  }
} else {
  await offlineProbe();
}
