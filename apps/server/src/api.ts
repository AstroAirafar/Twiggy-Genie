import { currentWeather } from './genie/weather.ts';
import { groups } from './commerce/groups.ts';
import express, { type RequestHandler, type ErrorRequestHandler } from 'express';
import { toNodeHandler } from 'better-auth/node';
import { apiError, currentUser, evaluationProfile, evaluationToken, profileInput, profileResponse } from '@twiggy/contracts';
import { transaction, type Database } from '@twiggy/db';
import type { readConfig } from './config.ts';
import type { Access } from './mcp/local.ts';
import { genieRoutes } from './genie/http.ts';
import type { Provider } from './genie/model.ts';
import { commerceRoutes } from './commerce/http.ts';
import { createAuth, issueBearer } from './identity.ts';
import { readProfile, saveProfile } from './profiles.ts';

// Token creation has a process ceiling. Inference also has a per-identity
// allowance so a busy conversation cannot consume every other user's share.
function requestLimit(max: number, perUser = false): RequestHandler {
  let until = 0, used = 0;
  const counts = new Map<string,number>();
  return (_req,res,next) => {
    const now = Date.now();
    if (now >= until) { until = now + 60000; used = 0; counts.clear(); }
    const key = perUser ? res.locals.owner ?? res.locals.actor : '*';
    const count = counts.get(key) ?? 0;
    if (count < max && used < max * (perUser ? 10 : 1)) {
      used++;
      counts.set(key,count+1);
      return next();
    }
    res.set('Retry-After',String(Math.ceil((until-now)/1000)));
    res.status(429).json({message:'Too many requests. Please retry in a minute.'});
  };
}

export function createApi(db: Database, config: ReturnType<typeof readConfig>, genie?: { access: Access; provider: Provider }) {
  const api = express.Router();
  const identity = createAuth(db, config);
  const { auth, identify, origins } = identity;
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  api.all('/auth/*splat', toNodeHandler(auth));
  api.use(express.json());
  const forecast=(config.WEATHER_ENABLED??(config.NODE_ENV==='test'?'false':'true'))==='true'?currentWeather:undefined;
  const inference = requestLimit(config.GENIE_REQUESTS_PER_MINUTE,true);
  api.use('/groups',groups(db,identity,config.ORDER_STEP_MS,genie?.provider,forecast,config.GROUP_INVITE_TTL_SECONDS,inference));

  api.post('/eval/token', requestLimit(config.TOKEN_REQUESTS_PER_MINUTE), async (req, res) => {
    const parsed = evaluationProfile.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Invalid evaluation profile.' });
    const token = await transaction(db.pool, async client => {
      const { rows } = await client.query<{ id: string }>(
        "INSERT INTO identities (kind) VALUES ('evaluation') RETURNING id",
      );
      const owner = rows[0]!.id;
      await saveProfile(client, owner, parsed.data);
      return issueBearer(client, owner, config.EVAL_TOKEN_TTL_SECONDS);
    });
    res.json(evaluationToken.parse({ token }));
  });

  api.get(['/session', '/me', '/profile'], async (req, res) => {
    const actor = await identify(req, res);
    if (!actor && req.path === '/session' && req.get('authorization') === undefined) return res.json(null);
    if (!actor) return res.status(401).json({ message: 'Please sign in.' });
    const profile = await readProfile(db.pool, actor.id);
    res.json(req.path !== '/profile' ? currentUser.parse({ ...actor, profile }) : profileResponse.parse({ profile }));
  });

  api.put('/profile', async (req, res) => {
    const origin = req.get('origin');
    if (origin && !origins.includes(origin)) return res.status(403).json({ message: 'Untrusted origin.' });
    const actor = await identify(req, res);
    if (!actor) return res.status(401).json({ message: 'Please sign in again.' });
    const parsed = profileInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: 'Check the profile fields and coordinates.' });
    const profile = await saveProfile(db.pool, actor.id, parsed.data);
    res.json(profileResponse.parse({ profile }));
  });

  if (genie) api.use('/genie', genieRoutes(db, { identify, origins }, genie.access, genie.provider,forecast,inference));
  api.use(commerceRoutes(db, { identify, origins }, config.ORDER_STEP_MS));

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const invalid = error.status === 400 || error.status === 413;
    const message = invalid ? 'Invalid request body.' : 'Unable to complete this request. Please try again.';
    res.status(invalid ? error.status : 500).json(apiError.parse({ message }));
  };
  api.use(onError);
  return api;
}
