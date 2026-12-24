import type { Forecast } from './weather.ts';
import { Router, type Request, type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import { transaction, type Database } from '@twiggy/db';
import { cartResult } from '@twiggy/contracts/commerce';
import { turnInput, type ChatEvent, type ThreadInfo, type Turn } from '@twiggy/contracts/genie';
import type { createAuth } from '../identity.ts';
import type { Access } from '../mcp/local.ts';
import { delivered } from '../commerce/preferences.ts';
import { readProfile } from '../profiles.ts';
import { label, runTurn } from './controller.ts';
import { updateCart, visible, type State } from './session.ts';
import type { Provider } from './model.ts';

type Row = ThreadInfo & { state: State };
type Identity = Pick<ReturnType<typeof createAuth>, 'identify' | 'origins'>;

export function genieRoutes(db: Database, { identify, origins }: Identity, access: Access, provider: Provider, forecast?:Forecast,
  inference:RequestHandler=(_req,_res,next)=>next()) {
  const router = Router();
  router.use(async (req, res, next) => {
    const origin = req.get('origin');
    if (origin && !origins.includes(origin)) return res.status(403).json({ message: 'Untrusted origin.' });
    const actor = await identify(req, res);
    if (!actor) return res.status(401).json({ message: 'Sign in to use Genie.' });
    const profile = await readProfile(db.pool, actor.id);
    if (!profile) return res.status(409).json({ message: 'Save a delivery profile before starting.' });
    res.locals.owner = actor.id;
    res.locals.profile = profile;
    next();
  });
  router.get('/', async (_req, res) => {
    res.json((await db.pool.query('SELECT id,title,revision FROM genie_threads WHERE owner_id=$1 ORDER BY updated_at DESC',
      [res.locals.owner])).rows);
  });
  router.post('/', async (_req, res) => {
    res.json((await db.pool.query('INSERT INTO genie_threads(owner_id) VALUES($1) RETURNING id,title,revision',
      [res.locals.owner])).rows[0]);
  });
  async function load(req: Request, res: Response) {
    const id = z.uuid().safeParse(req.params.id);
    const owner = res.locals.owner;
    const row = id.success ? (await db.pool.query<Row>(
      'SELECT id,title,revision,state FROM genie_threads WHERE id=$1 AND owner_id=$2', [id.data,owner])).rows[0] : undefined;
    if (!row) {
      res.status(404).json({ message: 'Conversation not found.' });
      return;
    }
    const turns = (await db.pool.query<{ result: Turn }>(`
      SELECT result FROM genie_turns WHERE thread_id=$1 AND owner_id=$2 AND result IS NOT NULL
      ORDER BY revision DESC LIMIT $3`, [row.id,owner,req.method === 'GET' ? 50 : 5])).rows.reverse().map(t => t.result);
    return { row, owner, turns };
  }

  router.get('/:id', async (req, res) => {
    const loaded = await load(req,res);
    if (!loaded) return;
    const { row, owner, turns } = loaded;
    const cart = await access.use(req.socket.localPort!, owner, async client =>
      cartResult.parse((await client.call('view_cart')).data));
    const previous = JSON.stringify(row.state);
    const before = row.state.cart;
    updateCart(row.state, cart);
    if (before?.version !== cart.version || before.profile_version !== cart.profile_version) {
      // Persist manual edits on refresh without overwriting a concurrently completed turn.
      await db.pool.query(`UPDATE genie_threads SET state=$1 WHERE id=$2 AND owner_id=$3 AND revision=$4
        AND state=$5::jsonb`, [row.state,row.id,owner,row.revision,previous]);
    }
    res.json(visible(row,row.state,turns));
  });

  router.post('/:id', inference, async (req, res) => {
    const input = turnInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ message: 'Check the message or action.' });
    const loaded = await load(req,res);
    if (!loaded) return;
    const { row, owner, turns } = loaded;
    const { request_id, revision, action } = input.data;
    const message = label(action);
    const conflict = () => res.status(409).json({ message: 'This conversation changed. Refresh before continuing.' });
    if (revision !== row.revision) return conflict();

    // Claim a revision before any remote work. Never replay a write after an interrupted response.
    const claimed = await transaction(db.pool, async c => {
      const locked = await c.query(`SELECT revision FROM genie_threads WHERE id=$1 AND owner_id=$2 FOR UPDATE`, [row.id,owner]);
      if (locked.rows[0]?.revision !== revision) return false;
      const created = await c.query(`INSERT INTO genie_turns(thread_id,owner_id,revision,request_id,message)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [row.id,owner,revision+1,request_id,message]);
      if (!created.rowCount) return false;
      await c.query(`UPDATE genie_threads SET state=state-'preview'-'second'-'overrun'-'recall',
        revision=revision+1,updated_at=clock_timestamp() WHERE id=$1 AND owner_id=$2`, [row.id,owner]);
      return true;
    });
    if (!claimed) return conflict();
    row.revision++;
    if (revision === 0) row.title = message.slice(0,64);
    res.set({ 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const emit = (event: ChatEvent) => {
      if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
    };
    emit({ type: 'accepted' });
    try {
      const turn = await access.use(req.socket.localPort!, owner, client => runTurn({
        state: row.state, action, forecast, profile: res.locals.profile, client, provider, history: turns, emit,
        meals: () => delivered(db.pool,owner),
        disconnected: () => res.destroyed,
      }));
      const saved = await transaction(db.pool, async c => {
        await c.query(`UPDATE genie_turns SET result=$1,metrics=$2 WHERE owner_id=$3 AND request_id=$4`,
          [turn,turn.metrics,owner,request_id]);
        return c.query(`UPDATE genie_threads SET title=$1,state=$2,updated_at=clock_timestamp()
          WHERE owner_id=$3 AND id=$4 AND revision=$5`, [row.title,row.state,owner,row.id,row.revision]);
      });
      if (!saved.rowCount || !row.state.cart) throw new Error('Refresh required');
      emit({ type: 'done', thread: visible(row,row.state,[turn]) });
    } catch {
      emit({ type: 'error', text: 'Connection interrupted. Refresh the conversation and check your cart before retrying.' });
    } finally {
      res.end();
    }
  });
  return router;
}
