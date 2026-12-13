import { formName, classifyDeck } from "@elixir-mcp/contracts";
import { cachedVocabulary as vocabulary } from "@elixir-mcp/ingest/card-roles";
/** A deck's archetype object (design §4.2): the grammar over the cards
 *  with their catalog costs, the vocabulary's version beside the
 *  grammar's. `cards` carry id, name, form and elixir_cost. */
export function archetypeOf(cards, vocab) {
  const a = classifyDeck(cards, vocab.roles);
  return {
    family: a.family,
    win_conditions: a.win_conditions,
    secondary_win_conditions: a.secondary_win_conditions,
    named_by: a.named_by,
    label: a.label,
    average_elixir: a.average_elixir,
    basis: a.basis,
    grammar_version: a.grammar_version,
    roles_version: vocab.version?.roles_version ?? null,
  };
}

/** A deck identity's cards with their catalog elixir costs, for the
 *  website's deck row (Home's sitting, design canvas 2026-11-13). Kept
 *  under a symbol so no tool's JSON carries it: the contract's deck shape
 *  does not change. Null for an identity that did not come from
 *  deckIdentities. */
const DECK_COSTS = Symbol("deck card costs");
export const deckCardsWithCost = (identity) => identity?.[DECK_COSTS] ?? null;

/** deckIdentities' statement ($1 the hashes): a deck's cards from its
 *  arrays (0255), in identity order. */
const DECK_IDENTITY_SQL = `select d.deck_hash, dc.card_id, dc.form, c.name, c.elixir_cost, c.rarity,
            d.tower_troop_id, t.name as tower_name
     from deck d
     left join lateral unnest(d.card_ids, d.card_forms) as dc(card_id, form)
       on true
     left join card c on c.card_id = dc.card_id
     left join card t on t.card_id = d.tower_troop_id
     where d.deck_hash = any($1)
     order by d.deck_hash, dc.card_id, dc.form`;

export async function deckIdentities(db, hashes) {
  const wanted = [...new Set(hashes.filter(Boolean))];
  if (wanted.length === 0) return new Map();
  const { rows } = await db.query(DECK_IDENTITY_SQL, [wanted]);
  const vocab = await vocabulary(db);
  const out = new Map();
  const costs = new Map();
  for (const r of rows) {
    if (!out.has(r.deck_hash)) {
      out.set(r.deck_hash, {
        cards: [],
        ...(r.tower_troop_id === null
          ? {}
          : { tower_troop: { id: r.tower_troop_id, name: r.tower_name } }),
      });
      costs.set(r.deck_hash, []);
    }
    if (r.card_id !== null) {
      out.get(r.deck_hash).cards.push({
        id: r.card_id,
        name: r.name,
        form: formName(r.form),
      });
      costs.get(r.deck_hash).push({
        id: r.card_id,
        name: r.name,
        form: r.form,
        rarity: r.rarity ?? null,
        elixir_cost: r.elixir_cost,
      });
    }
  }
  // The archetype on the value (design §4.1): every deck object the
  // contract serves passes through here.
  for (const [hash, identity] of out) {
    identity.archetype = archetypeOf(costs.get(hash) ?? [], vocab);
    identity[DECK_COSTS] = (costs.get(hash) ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      form: formName(c.form),
      rarity: c.rarity ?? null,
      elixir_cost: c.elixir_cost ?? null,
    }));
  }
  return out;
}
