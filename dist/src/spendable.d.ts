import { AddressTxsUtxo } from '@mempool/mempool.js/lib/interfaces/bitcoin/addresses';
/**
 * Says whether a UTXO is safe to spend as plain bitcoin: it holds no inscription,
 * rune or rare sat. Return false when unsure, or throw: a lookup that fails must
 * never let an asset be spent as payment or turned into a dummy.
 */
export type SpendableCheck = (utxo: AddressTxsUtxo) => Promise<boolean>;
export declare function requireSpendableCheck(isSpendable: unknown): SpendableCheck;
/**
 * Whether sats `[start, end)` include the first sat of any block: every uncommon,
 * rare, epic, legendary and mythic sat is one. Uses mainnet's subsidy schedule,
 * which ord also uses to number sats on test networks.
 */
export declare function rangeHasRareSat(start: number, end: number): boolean;
/**
 * A spendable check backed by an ord server's JSON API (`ord server`, run with
 * `--index-sats`). An output is spendable only if ord has indexed it and it holds
 * no inscription, no rune and no rare sat. Any failed lookup throws.
 *
 * Not covered: sat kinds ord doesn't know about, such as pizza or black sats.
 * Combine with your own check if those matter to you.
 */
export declare function createOrdSpendableCheck(ordUrl: string, options?: {
    fetch?: typeof fetch;
    headers?: Record<string, string>;
}): SpendableCheck;
//# sourceMappingURL=spendable.d.ts.map