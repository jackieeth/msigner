"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOrdSpendableCheck = exports.rangeHasRareSat = exports.requireSpendableCheck = void 0;
const interfaces_1 = require("./interfaces");
function requireSpendableCheck(isSpendable) {
    if (typeof isSpendable !== 'function') {
        throw new interfaces_1.InvalidArgumentError('A spendable check is required: without one, inscriptions and rare sats can be spent as payment. See createOrdSpendableCheck.');
    }
    return isSpendable;
}
exports.requireSpendableCheck = requireSpendableCheck;
const SUBSIDY_HALVING_INTERVAL = 210000;
const INITIAL_SUBSIDY = 50 * 100000000;
/**
 * Whether sats `[start, end)` include the first sat of any block: every uncommon,
 * rare, epic, legendary and mythic sat is one. Uses mainnet's subsidy schedule,
 * which ord also uses to number sats on test networks.
 */
function rangeHasRareSat(start, end) {
    if (!(start < end))
        return false;
    let epochStart = 0;
    for (let epoch = 0; epoch < 33; epoch++) {
        const subsidy = Math.floor(INITIAL_SUBSIDY / 2 ** epoch);
        if (subsidy === 0)
            return false;
        const epochEnd = epochStart + subsidy * SUBSIDY_HALVING_INTERVAL;
        if (start < epochEnd) {
            const blockStart = epochStart + Math.floor((start - epochStart) / subsidy) * subsidy;
            return blockStart === start || blockStart + subsidy < end;
        }
        epochStart = epochEnd;
    }
    return false;
}
exports.rangeHasRareSat = rangeHasRareSat;
/**
 * A spendable check backed by an ord server's JSON API (`ord server`, run with
 * `--index-sats`). An output is spendable only if ord has indexed it and it holds
 * no inscription, no rune and no rare sat. Any failed lookup throws.
 *
 * Not covered: sat kinds ord doesn't know about, such as pizza or black sats.
 * Combine with your own check if those matter to you.
 */
function createOrdSpendableCheck(ordUrl, options = {}) {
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
        const output = (await response.json());
        if (output.indexed === false || output.spent === true)
            return false;
        if (output.inscriptions?.length)
            return false;
        const runes = output.runes;
        if (Array.isArray(runes) ? runes.length > 0 : runes && Object.keys(runes).length > 0) {
            return false;
        }
        if (!Array.isArray(output.sat_ranges)) {
            throw new Error(`ord returned no sat ranges for ${outpoint}; run ord with --index-sats`);
        }
        return !output.sat_ranges.some(([start, end]) => rangeHasRareSat(start, end));
    };
}
exports.createOrdSpendableCheck = createOrdSpendableCheck;
//# sourceMappingURL=spendable.js.map