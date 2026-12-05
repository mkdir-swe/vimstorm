/**
 * The demo env's shop API with no Postgres: the shop's own app (`api/src/app.ts`, its routes, views
 * and `cartTotal` as the worktree has them) on an in-memory stand-in for its pool that answers the
 * store's queries (`api/src/store.ts`), the catalogue `api/src/seed.ts`'s. The demo env's
 * `abe/scripts/prototype-start` copies it into the prototype's worktree (`.scratch/prototype/api.ts`)
 * and runs it there with `tsx watch`, so an edit of the shop's code shows in the preview. A new cart
 * starts with `$HOME/shop-cart.json`'s lines (`[{ productId, quantity }]`) when there is one: the
 * driven app's clicks never reach the preview's page, so a scenario puts its cart there.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { buildApp } from '../../api/src/app.ts';
import { cartTotal, lineTotal, type CartLine } from '../../api/src/cart.ts';
import { PRODUCTS } from '../../api/src/seed.ts';

type Row = object;
type Item = { productId: number; quantity: number; added: number };

const products = PRODUCTS.map((p, i) => ({
  id: i + 1,
  slug: p.slug,
  name: p.name,
  description: p.description,
  priceCents: p.priceCents,
}));
const product = (id: unknown) => products.find((p) => p.id === Number(id));
const carts = new Map<string, Item[]>();
let added = 0;
const cartFile = join(process.env['HOME'] ?? '', 'shop-cart.json');
/** A new cart's lines: cartFile's, else none. */
const firstLines = (): Item[] => {
  if (!existsSync(cartFile)) return [];
  const read: unknown = JSON.parse(readFileSync(cartFile, 'utf8'));
  const lines: unknown[] = Array.isArray(read) ? read : [];
  return lines.flatMap((l) =>
    typeof l === 'object' && l !== null && 'productId' in l && 'quantity' in l
      ? [{ productId: Number(l.productId), quantity: Number(l.quantity), added: added++ }]
      : [],
  );
};

/** A cart's lines, oldest first, as the store reads them. */
const cartLines = (id: string): CartLine[] =>
  [...(carts.get(id) ?? [])]
    .sort((a, b) => a.added - b.added)
    .flatMap((i) => {
      const p = product(i.productId);
      return p ? [{ productId: p.id, name: p.name, unitPriceCents: p.priceCents, quantity: i.quantity }] : [];
    });

const answer = (rows: Row[], rowCount = rows.length) => ({ rows, rowCount });

/** The store's queries, by their words; anything else is refused. */
const query = async (text: string, params: readonly unknown[] = []) => {
  const sql = text.replace(/\s+/g, ' ').trim();
  const [cartId, productId, quantity, most] = params;
  const items = carts.get(String(cartId));

  if (sql === 'SELECT 1') return answer([{ '?column?': 1 }]);
  if (sql.startsWith('SELECT id, slug, name, description, price_cents'))
    return answer([...products].sort((a, b) => a.name.localeCompare(b.name)));
  if (sql.startsWith('INSERT INTO carts DEFAULT VALUES')) {
    const id = randomUUID();
    carts.set(id, firstLines());
    return answer([{ id }]);
  }
  if (sql === 'SELECT 1 FROM carts WHERE id = $1') return answer(items ? [{}] : []);
  if (sql === 'SELECT 1 FROM products WHERE id = $1') return answer(product(params[0]) ? [{}] : []);
  if (sql.startsWith('SELECT p.id AS "productId"')) return answer(cartLines(String(cartId)));
  if (sql.startsWith('INSERT INTO cart_items') && items) {
    const n = Number(quantity);
    const had = items.find((i) => i.productId === Number(productId));
    const adds = sql.includes('cart_items.quantity + EXCLUDED.quantity');
    if (!had) {
      items.push({ productId: Number(productId), quantity: n, added: added++ });
      return answer([], 1);
    }
    if (adds && had.quantity + n > Number(most)) return answer([], 0);
    had.quantity = adds ? had.quantity + n : n;
    return answer([], 1);
  }
  if (sql.startsWith('DELETE FROM cart_items') && items) {
    carts.set(String(cartId), items.filter((i) => i.productId !== Number(productId)));
    return answer([]);
  }
  throw new Error(`the rig's stand-in pool does not know: ${sql}`);
};

const pool = { query, end: async () => undefined };
// eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- a stand-in for the pool: Store calls only query
const app = buildApp({ pool: pool as unknown as pg.Pool });

// A new cart is answered with what it holds (the shop's own answer says nothing: its carts start empty).
app.addHook('onSend', async (request, _reply, payload) => {
  if (request.method !== 'POST' || request.url !== '/api/carts' || typeof payload !== 'string') return payload;
  const made: unknown = JSON.parse(payload);
  if (typeof made !== 'object' || made === null || !('id' in made)) return payload;
  const id = String(made.id);
  const lines = cartLines(id);
  return JSON.stringify({ id, lines: lines.map((l) => ({ ...l, lineTotalCents: lineTotal(l) })), totalCents: cartTotal(lines) });
});

await app.listen({ port: Number(process.env['API_PORT'] ?? 3001), host: '127.0.0.1' });
