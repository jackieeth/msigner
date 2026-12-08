import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { InvalidArgumentError } from './interfaces';

bitcoin.initEccLib(ecc);

/** The only signature type that lets a buyer complete a seller's listing. */
export const SELLER_SIGHASH =
  bitcoin.Transaction.SIGHASH_SINGLE | bitcoin.Transaction.SIGHASH_ANYONECANPAY;

type PsbtInputData = bitcoin.Psbt['data']['inputs'][number];

export function unsignedTransaction(psbt: bitcoin.Psbt): bitcoin.Transaction {
  return bitcoin.Transaction.fromBuffer(
    (psbt.data.globalMap.unsignedTx as any).toBuffer(),
  );
}

/** Splits a serialized witness into its stack items. */
function witnessStack(witness: Buffer): Buffer[] {
  let offset = 0;
  const readVarInt = (): number => {
    const first = witness[offset++];
    if (first < 0xfd) return first;
    if (first === 0xfd) {
      const value = witness.readUInt16LE(offset);
      offset += 2;
      return value;
    }
    if (first === 0xfe) {
      const value = witness.readUInt32LE(offset);
      offset += 4;
      return value;
    }
    throw new InvalidArgumentError('Invalid witness in the seller PSBT');
  };

  try {
    const count = readVarInt();
    const stack: Buffer[] = [];
    for (let index = 0; index < count; index++) {
      const length = readVarInt();
      if (offset + length > witness.length) {
        throw new InvalidArgumentError('Invalid witness in the seller PSBT');
      }
      stack.push(witness.subarray(offset, offset + length));
      offset += length;
    }
    return stack;
  } catch (error) {
    if (error instanceof InvalidArgumentError) throw error;
    throw new InvalidArgumentError('Invalid witness in the seller PSBT');
  }
}

const isTaproot = (script: Buffer) =>
  script.length === 34 && script[0] === 0x51 && script[1] === 0x20;
const isP2wpkh = (script: Buffer) =>
  script.length === 22 && script[0] === 0x00 && script[1] === 0x14;
const isP2sh = (script: Buffer) =>
  script.length === 23 &&
  script[0] === 0xa9 &&
  script[1] === 0x14 &&
  script[22] === 0x87;

function requireSellerSighash(hashType: number) {
  if (hashType !== SELLER_SIGHASH) {
    throw new InvalidArgumentError(
      'The seller signature must use SIGHASH_SINGLE|ANYONECANPAY',
    );
  }
}

function verifyTaproot(
  tx: bitcoin.Transaction,
  script: Buffer,
  value: number,
  input: PsbtInputData,
) {
  let signature: Buffer | undefined = input.tapKeySig;
  if (!signature && input.finalScriptWitness) {
    const stack = witnessStack(input.finalScriptWitness);
    if (stack.length === 1) signature = stack[0];
  }
  if (!signature) {
    throw new InvalidArgumentError('The seller PSBT has no signature');
  }
  if (signature.length !== 65) {
    // A 64-byte signature means SIGHASH_DEFAULT, which commits to every input.
    throw new InvalidArgumentError(
      'The seller signature must use SIGHASH_SINGLE|ANYONECANPAY',
    );
  }
  requireSellerSighash(signature[64]);

  const hash = tx.hashForWitnessV1(0, [script], [value], SELLER_SIGHASH);
  if (!ecc.verifySchnorr(hash, script.subarray(2), signature.subarray(0, 64))) {
    throw new InvalidArgumentError('The seller signature is invalid');
  }
}

function verifyP2wpkh(
  tx: bitcoin.Transaction,
  witnessProgram: Buffer,
  value: number,
  input: PsbtInputData,
) {
  const pubkeyHash = witnessProgram.subarray(2);
  const matches = (pubkey: Buffer) =>
    pubkey.length === 33 && bitcoin.crypto.hash160(pubkey).equals(pubkeyHash);

  let found = input.partialSig?.find((entry) => matches(entry.pubkey));
  if (!found && input.finalScriptWitness) {
    const stack = witnessStack(input.finalScriptWitness);
    if (stack.length === 2 && matches(stack[1])) {
      found = { pubkey: stack[1], signature: stack[0] };
    }
  }
  if (!found) {
    throw new InvalidArgumentError('The seller PSBT has no signature');
  }

  let decoded: { signature: Buffer; hashType: number };
  try {
    decoded = bitcoin.script.signature.decode(found.signature);
  } catch {
    throw new InvalidArgumentError('The seller signature is malformed');
  }
  requireSellerSighash(decoded.hashType);

  const scriptCode = bitcoin.payments.p2pkh({ hash: pubkeyHash })
    .output as Buffer;
  const hash = tx.hashForWitnessV0(0, scriptCode, value, SELLER_SIGHASH);
  let valid = false;
  try {
    valid = ecc.verify(hash, found.pubkey, decoded.signature, true);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new InvalidArgumentError('The seller signature is invalid');
  }
}

function p2shRedeemScript(input: PsbtInputData): Buffer | null {
  if (input.redeemScript) return input.redeemScript;
  if (!input.finalScriptSig) return null;
  const chunks = bitcoin.script.decompile(input.finalScriptSig);
  const redeemScript = chunks?.length === 1 ? chunks[0] : null;
  return Buffer.isBuffer(redeemScript) ? redeemScript : null;
}

/**
 * Checks a seller's signed listing PSBT: one input and one output, signed with
 * SIGHASH_SINGLE|ANYONECANPAY by the key that owns the input. Supports taproot,
 * P2WPKH and P2SH-P2WPKH sellers.
 */
export function verifySellerListingPsbt(listing: bitcoin.Psbt): void {
  if (listing.inputCount !== 1 || listing.txOutputs.length !== 1) {
    throw new InvalidArgumentError(
      'The seller PSBT must have one input and one output',
    );
  }
  const input = listing.data.inputs[0];
  if (!input.witnessUtxo) {
    throw new InvalidArgumentError('The seller PSBT has no input amount');
  }
  const script = input.witnessUtxo.script;
  const value = input.witnessUtxo.value;
  const tx = unsignedTransaction(listing);

  if (isTaproot(script)) {
    verifyTaproot(tx, script, value, input);
  } else if (isP2wpkh(script)) {
    verifyP2wpkh(tx, script, value, input);
  } else if (isP2sh(script)) {
    const redeemScript = p2shRedeemScript(input);
    if (
      !redeemScript ||
      !isP2wpkh(redeemScript) ||
      !bitcoin.crypto.hash160(redeemScript).equals(script.subarray(2, 22))
    ) {
      throw new InvalidArgumentError('The seller PSBT has no valid redeem script');
    }
    verifyP2wpkh(tx, redeemScript, value, input);
  } else {
    throw new InvalidArgumentError("The seller's address type is not supported");
  }
}

/**
 * Puts a seller's verified signed input into the buyer's PSBT at `index`. The
 * signature only commits to that input and the output at the same index, so both
 * must be exactly what the seller signed.
 */
export function mergeSellerInput(
  buyer: bitcoin.Psbt,
  index: number,
  signedListingPSBTBase64: string,
): void {
  let seller: bitcoin.Psbt;
  try {
    seller = bitcoin.Psbt.fromBase64(signedListingPSBTBase64);
  } catch {
    throw new InvalidArgumentError('Invalid seller PSBT');
  }
  verifySellerListingPsbt(seller);

  const sellerTx = unsignedTransaction(seller);
  const buyerTx = unsignedTransaction(buyer);
  const sellerIn = sellerTx.ins[0];
  const buyerIn = buyerTx.ins[index];
  const sellerOut = sellerTx.outs[0];
  const buyerOut = buyerTx.outs[index];
  if (!buyerIn || !buyerOut) {
    throw new InvalidArgumentError(
      `The buying PSBT has no input and output at seller index ${index}`,
    );
  }
  if (
    !buyerIn.hash.equals(sellerIn.hash) ||
    buyerIn.index !== sellerIn.index ||
    buyerIn.sequence !== sellerIn.sequence
  ) {
    throw new InvalidArgumentError(
      `The seller PSBT spends a different output than buying PSBT input ${index}`,
    );
  }
  if (!buyerOut.script.equals(sellerOut.script) || buyerOut.value !== sellerOut.value) {
    throw new InvalidArgumentError(
      `The seller PSBT pays differently than buying PSBT output ${index}`,
    );
  }
  if (buyerTx.version !== sellerTx.version || buyerTx.locktime !== sellerTx.locktime) {
    throw new InvalidArgumentError(
      'The seller PSBT has a different version or locktime than the buying PSBT',
    );
  }
  const expected = buyer.data.inputs[index].witnessUtxo;
  const signed = seller.data.inputs[0].witnessUtxo!;
  if (expected && (!expected.script.equals(signed.script) || expected.value !== signed.value)) {
    throw new InvalidArgumentError(
      `The seller PSBT signs for a different amount or script than buying PSBT input ${index}`,
    );
  }

  (buyer.data.globalMap.unsignedTx as any).tx.ins[index] = (
    seller.data.globalMap.unsignedTx as any
  ).tx.ins[0];
  buyer.data.inputs[index] = seller.data.inputs[0];
}
