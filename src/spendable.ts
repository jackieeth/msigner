import { AddressTxsUtxo } from '@mempool/mempool.js/lib/interfaces/bitcoin/addresses';
import { InvalidArgumentError } from './interfaces';

/**
 * Says whether a UTXO is safe to spend as plain bitcoin: it holds no inscription,
 * rune or rare sat. Return false when unsure, or throw: a lookup that fails must
 * never let an asset be spent as payment or turned into a dummy.
 */
export type SpendableCheck = (utxo: AddressTxsUtxo) => Promise<boolean>;

export function requireSpendableCheck(isSpendable: unknown): SpendableCheck {
  if (typeof isSpendable !== 'function') {
    throw new InvalidArgumentError(
      'A spendable check is required: without one, inscriptions and rare sats can be spent as payment. See createOrdSpendableCheck.',
    );
  }
  return isSpendable as SpendableCheck;
}

const SUBSIDY_HALVING_INTERVAL = 210_000;
const INITIAL_SUBSIDY = 50 * 100_000_000;

/**
 * Whether sats `[start, end)` include the first sat of any block: every uncommon,
 * rare, epic, legendary and mythic sat is one. Uses mainnet's subsidy schedule,
 * which ord also uses to number sats on test networks.
 */
export function rangeHasRareSat(start: number, end: number): boolean {
  if (!(start < end)) return false;
  let epochStart = 0;
  for (let epoch = 0; epoch < 33; epoch++) {
    const subsidy = Math.floor(INITIAL_SUBSIDY / 2 ** epoch);
    if (subsidy === 0) return false;
    const epochEnd = epochStart + subsidy * SUBSIDY_HALVING_INTERVAL;
    if (start < epochEnd) {
      const blockStart =
        epochStart + Math.floor((start - epochStart) / subsidy) * subsidy;
      return blockStart === start || blockStart + subsidy < end;
    }
    epochStart = epochEnd;
  }
  return false;
}

interface OrdOutput {
  indexed?: boolean;
  spent?: boolean;
  inscriptions?: unknown[];
  runes?: unknown[] | Record<string, unknown>;
  sat_ranges?: Array<[number, number]> | null;
}

/**
 * A spendable check backed by an ord server's JSON API (`ord server`, run with
 * `--index-sats`). An output is spendable only if ord has indexed it and it holds
 * no inscription, no rune and no rare sat. Any failed lookup throws.
 *
 * Not covered: sat kinds ord doesn't know about, such as pizza or black sats.
 * Combine with your own check if those matter to you.
 */
export function createOrdSpendableCheck(
  ordUrl: string,
  options: { fetch?: typeof fetch; headers?: Record<string, string> } = {},
): SpendableCheck {
  const base = ordUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? fetch;
  return async (utxo) => {
    const outpoint = `${utxo.txid}:${utxo.vout}`;
    const response = await fetchImpl(`${base}/output/${outpoint}`, {
      headers: { Accept: 'application/json', ...options.headers },
    });
    if (!response.ok) {
      throw new Error(`ord lookup for ${outpoint} failed: ${response.status}`);
    }
    const output = (await response.json()) as OrdOutput;
    if (output.indexed === false || output.spent === true) return false;
    if (output.inscriptions?.length) return false;
    const runes = output.runes;
    if (Array.isArray(runes) ? runes.length > 0 : runes && Object.keys(runes).length > 0) {
      return false;
    }
    if (!Array.isArray(output.sat_ranges)) {
      throw new Error(
        `ord returned no sat ranges for ${outpoint}; run ord with --index-sats`,
      );
    }
    return !output.sat_ranges.some(([start, end]) => rangeHasRareSat(start, end));
  };
}
