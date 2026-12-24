import { GoogleGenAI, type Content, type Part, type GenerateContentResponseUsageMetadata } from '@google/genai';
import { modelId } from '../config.ts';
import { instructions, type Context, type Provider, type Proposal } from './model.ts';

export function googleClient(env: NodeJS.ProcessEnv) {
  const project = env.GOOGLE_CLOUD_PROJECT;
  const location = env.GOOGLE_CLOUD_LOCATION;
  if (!project || !location) throw new Error('Vertex project and location required');
  return new GoogleGenAI({ vertexai: true, project, location });
}

// Keep the supported JSON Schema vocabulary and discard transport-only annotations.
function schema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(schema);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) =>
    !['$schema','additionalProperties','pattern','default','format','exclusiveMinimum'].includes(key))
    .map(([key,v]) => [key, schema(v)]));
}

export function declarations(tools: Context['tools']) {
  return tools.map(({ name, description, inputSchema }) => {
    // The atomic meal operation requires server-checked history and menu data.
    const parameters = structuredClone(inputSchema);
    if (name === 'add_to_cart' && parameters.properties) {
      delete parameters.properties.items;
      delete parameters.properties.checks;
      delete parameters.properties.profile_version;
      const action = parameters.properties.action as { enum?: string[] } | undefined;
      if (action?.enum) action.enum = action.enum.filter(item => item !== 'meal');
    }
    return { name, description, parametersJsonSchema: schema(parameters) };
  });
}

function account(m: Context['metrics'], usage?: GenerateContentResponseUsageMetadata) {
  if (usage?.totalTokenCount === undefined) return;
  m.meteredCalls++;
  m.input += usage.promptTokenCount ?? 0;
  m.output += usage.candidatesTokenCount ?? 0;
  m.thoughts += usage.thoughtsTokenCount ?? 0;
  m.toolPrompt += usage.toolUsePromptTokenCount ?? 0;
  m.cached += usage.cachedContentTokenCount ?? 0;
  m.total += usage.totalTokenCount;
}

export function vertexProvider(env: NodeJS.ProcessEnv): Provider {
  const model = modelId(env);
  let ai: GoogleGenAI | undefined;
  return {
    model,
    start({ instruction, responseSchema, history, state, message, tools, write, metrics }) {
      const contents: Content[] = history.flatMap(turn => [
        { role: 'user', parts: [{ text: turn.message }] },
        { role: 'model', parts: [{ text: turn.text }] },
      ]);
      contents.push({ role: 'user', parts: [{ text: 'Current state ' + JSON.stringify(state) }, { text: message }] });
      const functions = declarations(tools);
      return async responses => {
        if (responses.length) contents.push({ role: 'user', parts: responses.map(({ call, result }) => ({
          functionResponse: { name: call.name, id: call.id, response: result },
        })) });
        const parts: Part[] = [];
        const calls: Proposal[] = [];
        let usage: GenerateContentResponseUsageMetadata | undefined;
        try {
          ai ??= googleClient(env);
          metrics.modelCalls++;
          const stream = await ai.models.generateContentStream({
            model, contents, config: {
              systemInstruction: instruction ?? (functions.length ? instructions : 'Ask one short clarifying question according to the decision in the current state. Do not assume any actions or offer specific dishes.'),
              responseMimeType: instruction ? 'application/json' : undefined,
              responseJsonSchema: responseSchema ? schema(responseSchema) : undefined,
              tools: functions.length ? [{ functionDeclarations: functions }] : undefined,
              httpOptions: { timeout: 30000, retryOptions: { attempts: 1 } },
              abortSignal: AbortSignal.timeout(35000),
            },
          });
          for await (const chunk of stream) {
            for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
              // Preserve complete signed parts in their original order for this tool loop only.
              parts.push(part);
              const call = part.functionCall;
              if (call?.name) calls.push({ name: call.name, id: call.id, args: call.args ?? {} });
              if (part.text && !part.thought) write(part.text);
            }
            if (chunk.usageMetadata?.totalTokenCount !== undefined) usage = chunk.usageMetadata;
          }
          if (!calls.length && !parts.some(p => p.text && !p.thought)) throw new Error('Empty response');
          contents.push({ role: 'model', parts });
          return calls;
        } catch (e) {
          const status = e && typeof e === 'object' && 'status' in e ? Number(e.status) : undefined;
          const reason = status ? 'Vertex HTTP ' + status : e instanceof Error && /timeout|abort/i.test(e.name) ? 'Timeout' : 'Provider unavailable';
          metrics.providerErrors.push(reason);
          throw new Error(reason);
        } finally {
          account(metrics, usage);
        }
      };
    },
  };
}
