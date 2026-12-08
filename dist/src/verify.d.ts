import * as bitcoin from 'bitcoinjs-lib';
/** The only signature type that lets a buyer complete a seller's listing. */
export declare const SELLER_SIGHASH: number;
export declare function unsignedTransaction(psbt: bitcoin.Psbt): bitcoin.Transaction;
/**
 * Checks a seller's signed listing PSBT: one input and one output, signed with
 * SIGHASH_SINGLE|ANYONECANPAY by the key that owns the input. Supports taproot,
 * P2WPKH and P2SH-P2WPKH sellers.
 */
export declare function verifySellerListingPsbt(listing: bitcoin.Psbt): void;
/**
 * Puts a seller's verified signed input into the buyer's PSBT at `index`. The
 * signature only commits to that input and the output at the same index, so both
 * must be exactly what the seller signed.
 */
export declare function mergeSellerInput(buyer: bitcoin.Psbt, index: number, signedListingPSBTBase64: string): void;
//# sourceMappingURL=verify.d.ts.map