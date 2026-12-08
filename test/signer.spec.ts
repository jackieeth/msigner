import * as bitcoin from 'bitcoinjs-lib';
import * as chai from 'chai';
import * as ecc from 'tiny-secp256k1';
import {
  BuyerSigner,
  createOrdSpendableCheck,
  IListingState,
  IOrdItem,
  rangeHasRareSat,
  SELLER_SIGHASH,
  SellerSigner,
  SpendableCheck,
  utxo,
} from '../src';
import { mempoolBitcoin } from '../src/vendors/mempool';

const expect = chai.expect;
bitcoin.initEccLib(ecc);

// ---------------------------------------------------------------------------
// Offline chain: transactions served by txid, fixed fee rates.
// ---------------------------------------------------------------------------

const FEE_RATE = 2;
const chainTxs = new Map<string, bitcoin.Transaction>();
const realFetch = globalThis.fetch;

before(() => {
  (globalThis as any).fetch = async (url: string) => {
    const tx = String(url).match(/\/api\/tx\/([0-9a-f]{64})\/hex$/);
    if (tx) {
      const found = chainTxs.get(tx[1]);
      return new Response(found ? found.toHex() : 'not found', {
        status: found ? 200 : 404,
      });
    }
    if (String(url).endsWith('/api/v1/fees/recommended')) {
      return Response.json({ economyFee: FEE_RATE });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  (mempoolBitcoin.fees as any).getFeesRecommended = async () => ({
    fastestFee: FEE_RATE,
    halfHourFee: FEE_RATE,
    hourFee: FEE_RATE,
    economyFee: FEE_RATE,
    minimumFee: FEE_RATE,
  });
});

after(() => {
  (globalThis as any).fetch = realFetch;
});

let nonce = 0;
/** A confirmed transaction paying `values` to `script`, known to the fake chain. */
function fund(script: Buffer, values: number[]): bitcoin.Transaction {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32, ++nonce), 0);
  for (const value of values) tx.addOutput(script, value);
  chainTxs.set(tx.getId(), tx);
  return tx;
}

function utxoOf(tx: bitcoin.Transaction, vout: number): utxo {
  return {
    txid: tx.getId(),
    vout,
    value: tx.outs[vout].value,
    status: { confirmed: true, block_height: 1, block_hash: '', block_time: 0 },
    tx,
  };
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

const toXOnly = (pubkey: Buffer) => pubkey.subarray(1, 33);

function taprootKey(seed: number) {
  const secret = Buffer.alloc(32, seed);
  const pubkey = Buffer.from(ecc.pointFromScalar(secret, true)!);
  const internal = toXOnly(pubkey);
  const payment = bitcoin.payments.p2tr({ internalPubkey: internal });
  const even = pubkey[0] === 2 ? secret : Buffer.from(ecc.privateNegate(secret));
  const tweaked = Buffer.from(
    ecc.privateAdd(even, bitcoin.crypto.taggedHash('TapTweak', internal))!,
  );
  const signer = {
    publicKey: Buffer.from(ecc.pointFromScalar(tweaked, true)!),
    sign: () => {
      throw new Error('taproot key signs with Schnorr');
    },
    signSchnorr: (hash: Buffer) => Buffer.from(ecc.signSchnorr(hash, tweaked)),
  };
  return {
    address: payment.address!,
    script: payment.output!,
    internalKey: internal.toString('hex'),
    publicKey: pubkey.toString('hex'),
    signer,
  };
}

function p2wpkhKey(seed: number) {
  const secret = Buffer.alloc(32, seed);
  const pubkey = Buffer.from(ecc.pointFromScalar(secret, true)!);
  const payment = bitcoin.payments.p2wpkh({ pubkey });
  return {
    address: payment.address!,
    script: payment.output!,
    signer: {
      publicKey: pubkey,
      sign: (hash: Buffer) => Buffer.from(ecc.sign(hash, secret)),
    },
  };
}

const seller = taprootKey(1);
const seller2 = taprootKey(2);
const buyer = taprootKey(3);
const platform = taprootKey(4).address;

function listingFor(
  key: { address: string; internalKey?: string },
  ordinal: bitcoin.Transaction,
  price: number,
  outputValue = ordinal.outs[0].value,
): IListingState {
  const item: IOrdItem = {
    id: `${ordinal.getId()}i0`,
    contentURI: '',
    contentType: '',
    contentPreviewURI: '',
    sat: 0,
    satName: '',
    genesisTransaction: ordinal.getId(),
    inscriptionNumber: 0,
    chain: 'btc',
    owner: key.address,
    location: `${ordinal.getId()}:0:0`,
    output: `${ordinal.getId()}:0`,
    outputValue,
    listed: true,
  };
  return {
    seller: {
      makerFeeBp: 2,
      sellerOrdAddress: key.address,
      price,
      ordItem: item,
      sellerReceiveAddress: key.address,
      tapInternalKey: key.internalKey,
    },
  };
}

function withBuyer(listing: IListingState, dummies: utxo[], payments: utxo[]) {
  listing.buyer = {
    takerFeeBp: 1,
    buyerAddress: buyer.address,
    buyerTokenReceiveAddress: buyer.address,
    feeRateTier: 'economyFee',
    buyerPublicKey: buyer.publicKey,
    buyerDummyUTXOs: dummies,
    buyerPaymentUTXOs: payments,
  };
  return listing;
}

/** The seller signs their listing PSBT the way a wallet would. */
async function signedListing(listing: IListingState, sign = seller.signer) {
  const { seller: state } = await SellerSigner.generateUnsignedListingPSBTBase64(
    listing,
  );
  const psbt = bitcoin.Psbt.fromBase64(state.unsignedListingPSBTBase64!);
  psbt.signInput(0, sign as any, [SELLER_SIGHASH]);
  return psbt;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const ins = (psbt: bitcoin.Psbt) =>
  psbt.data.inputs.map((input, index) =>
    input.witnessUtxo
      ? input.witnessUtxo.value
      : bitcoin.Transaction.fromBuffer(input.nonWitnessUtxo!).outs[
          psbt.txInputs[index].index
        ].value,
  );
const outs = (psbt: bitcoin.Psbt) => psbt.txOutputs.map((output) => output.value);

/** Where each input's and output's sats start, under first-in-first-out. */
function starts(values: number[]) {
  let offset = 0;
  return values.map((value) => {
    const start = offset;
    offset += value;
    return start;
  });
}

const allSpendable: SpendableCheck = async () => true;

// ---------------------------------------------------------------------------

describe('buying PSBT', () => {
  it('counts the seller input, so the fee is only the estimate', async () => {
    const ordinal = fund(seller.script, [10_000]);
    const funds = fund(buyer.script, [600, 600, 200_000]);
    const listing = withBuyer(
      listingFor(seller, ordinal, 100_000),
      [utxoOf(funds, 0), utxoOf(funds, 1)],
      [utxoOf(funds, 2)],
    );

    const { buyer: state } = await BuyerSigner.generateUnsignedBuyingPSBTBase64(
      listing,
      platform,
    );
    const psbt = bitcoin.Psbt.fromBase64(state!.unsignedBuyingPSBTBase64!);
    const fee = sum(ins(psbt)) - sum(outs(psbt));
    // Before the fix the ordinal's 10,000 sats went to miners on top of this.
    expect(fee).to.be.greaterThan(0).and.lessThan(2_000);
    // The ordinal output starts exactly where the seller's input does.
    expect(starts(outs(psbt))[1]).to.equal(starts(ins(psbt))[2]);
    expect(outs(psbt)[1]).to.equal(10_000);
  });

  it("refuses a listing whose outputValue isn't the UTXO's value", async () => {
    const ordinal = fund(seller.script, [10_000]);
    const funds = fund(buyer.script, [600, 600, 200_000]);
    const listing = withBuyer(
      listingFor(seller, ordinal, 100_000, 546),
      [utxoOf(funds, 0), utxoOf(funds, 1)],
      [utxoOf(funds, 2)],
    );
    let error: Error | undefined;
    await BuyerSigner.generateUnsignedBuyingPSBTBase64(listing, platform).catch(
      (e) => (error = e),
    );
    expect(error?.message).to.match(/does not match the seller UTXO value/);
  });

  it('batch: keeps every ordinal aligned with dummies above 600 sats', async () => {
    const ordinals = [fund(seller.script, [546]), fund(seller2.script, [330])];
    const funds = fund(buyer.script, [700, 1_000, 900, 500_000]);
    const listings = [
      withBuyer(
        listingFor(seller, ordinals[0], 50_000),
        [utxoOf(funds, 0), utxoOf(funds, 1), utxoOf(funds, 2)],
        [utxoOf(funds, 3)],
      ),
      listingFor(seller2, ordinals[1], 70_000),
    ];

    const result = await BuyerSigner.generateUnsignedBatchBuyingPSBTBase64(
      listings,
      platform,
    );
    const psbt = bitcoin.Psbt.fromBase64(result.unsignedBuyingPSBTBase64);
    const [inStarts, outStarts] = [starts(ins(psbt)), starts(outs(psbt))];

    expect(outs(psbt)[0]).to.equal(700 + 1_000 + 900);
    // Inputs: 3 dummies, then sellers at 3 and 4. Outputs: dummy total, ordinals at 1 and 2.
    expect(outStarts[1]).to.equal(inStarts[3]);
    expect(outStarts[2]).to.equal(inStarts[4]);
    expect(outs(psbt).slice(1, 3)).to.deep.equal([546, 330]);

    // Platform fee uses the buyer's taker fee and each seller's maker fee.
    const takerPlusMaker = 1 + 2;
    const platformFee =
      Math.floor((50_000 * takerPlusMaker) / 100) +
      Math.floor((70_000 * takerPlusMaker) / 100);
    expect(outs(psbt)[5]).to.equal(platformFee);

    const fee = sum(ins(psbt)) - sum(outs(psbt));
    expect(fee).to.be.greaterThan(0).and.lessThan(10_000);
  });
});

describe('spendable checks', () => {
  const funds = () => fund(buyer.script, [600, 800, 50_000, 90_000]);
  const asset = (blocked: utxo[]): SpendableCheck => async (candidate) =>
    !blocked.some((b) => b.txid === candidate.txid && b.vout === candidate.vout);

  it('are required', async () => {
    const tx = funds();
    for (const call of [
      () => BuyerSigner.selectDummyUTXOs([utxoOf(tx, 0)], undefined as any),
      () =>
        BuyerSigner.selectPaymentUTXOs(
          [utxoOf(tx, 2)],
          1_000,
          3,
          6,
          'economyFee',
          undefined as any,
        ),
      () =>
        BuyerSigner.generateUnsignedCreateDummyUtxoPSBTBase64(
          buyer.address,
          undefined,
          [utxoOf(tx, 2)],
          'economyFee',
          undefined as any,
        ),
    ]) {
      let error: Error | undefined;
      await call().catch((e) => (error = e));
      expect(error?.message).to.match(/spendable check is required/);
    }
  });

  it('keep assets out of dummies and payments', async () => {
    const tx = funds();
    const [dummyA, dummyB, small, large] = [0, 1, 2, 3].map((vout) =>
      utxoOf(tx, vout),
    );

    expect(await BuyerSigner.selectDummyUTXOs([dummyA, dummyB], asset([dummyA]))).to
      .be.null;

    const payment = await BuyerSigner.selectPaymentUTXOs(
      [small, large],
      10_000,
      3,
      6,
      'economyFee',
      asset([large]),
    );
    expect(payment.map((u) => u.vout)).to.deep.equal([2]);

    const created = bitcoin.Psbt.fromBase64(
      await BuyerSigner.generateUnsignedCreateDummyUtxoPSBTBase64(
        buyer.address,
        undefined,
        [large, small],
        'economyFee',
        asset([large]),
      ),
    );
    expect(created.txInputs.map((input) => input.index)).to.deep.equal([2]);
  });

  it('fail closed when the check throws', async () => {
    const tx = funds();
    let error: Error | undefined;
    await BuyerSigner.selectPaymentUTXOs(
      [utxoOf(tx, 3)],
      10_000,
      3,
      6,
      'economyFee',
      async () => {
        throw new Error('ord is down');
      },
    ).catch((e) => (error = e));
    expect(error?.message).to.equal('ord is down');
  });

  it('find rare sats in ranges', () => {
    expect(rangeHasRareSat(0, 1)).to.equal(true);
    expect(rangeHasRareSat(1, 5_000_000_000)).to.equal(false);
    expect(rangeHasRareSat(1, 5_000_000_001)).to.equal(true);
    expect(rangeHasRareSat(5_000_000_000, 5_000_000_001)).to.equal(true);
    // After the first halving blocks are 25 BTC apart.
    const halving = 50 * 1e8 * 210_000;
    expect(rangeHasRareSat(halving - 1, halving)).to.equal(false);
    expect(rangeHasRareSat(halving, halving + 1)).to.equal(true);
    expect(rangeHasRareSat(halving + 1, halving + 25 * 1e8)).to.equal(false);
    expect(rangeHasRareSat(halving + 1, halving + 25 * 1e8 + 1)).to.equal(true);
  });

  it('read assets from ord', async () => {
    const answers: Record<string, unknown> = {
      clean: { indexed: true, inscriptions: [], runes: {}, sat_ranges: [[1, 2]] },
      inscribed: { indexed: true, inscriptions: ['abci0'], runes: {}, sat_ranges: [[1, 2]] },
      runeMap: { indexed: true, inscriptions: [], runes: { X: {} }, sat_ranges: [[1, 2]] },
      runeList: { indexed: true, inscriptions: [], runes: [['X', 1]], sat_ranges: [[1, 2]] },
      rare: { indexed: true, inscriptions: [], runes: {}, sat_ranges: [[0, 600]] },
      unindexed: { indexed: false, inscriptions: [], runes: {}, sat_ranges: null },
      noSatIndex: { indexed: true, inscriptions: [], runes: {} },
    };
    const check = createOrdSpendableCheck('http://ord.test/', {
      fetch: (async (url: string) => {
        const name = String(url).split('/output/')[1].split(':')[0];
        if (name === 'down') return new Response('', { status: 500 });
        return Response.json(answers[name]);
      }) as any,
    });
    const at = (name: string) => check({ txid: name, vout: 0 } as any);

    expect(await at('clean')).to.equal(true);
    for (const name of ['inscribed', 'runeMap', 'runeList', 'rare', 'unindexed']) {
      expect(await at(name), name).to.equal(false);
    }
    for (const name of ['down', 'noSatIndex']) {
      let error: Error | undefined;
      await at(name).catch((e) => (error = e));
      expect(error, name).to.be.instanceOf(Error);
    }
  });
});

describe('merging the seller signature', () => {
  async function single() {
    const ordinal = fund(seller.script, [10_000]);
    const funds = fund(buyer.script, [600, 600, 200_000]);
    const listing = withBuyer(
      listingFor(seller, ordinal, 100_000),
      [utxoOf(funds, 0), utxoOf(funds, 1)],
      [utxoOf(funds, 2)],
    );
    const signed = await signedListing(listing);
    const { buyer: state } = await BuyerSigner.generateUnsignedBuyingPSBTBase64(
      listing,
      platform,
    );
    return { listing, signed, buying: state!.unsignedBuyingPSBTBase64! };
  }

  const mergeError = (listing: string, buying: string) => {
    try {
      BuyerSigner.mergeSignedBuyingPSBTBase64(listing, buying);
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  };

  it('accepts a valid taproot seller signature', async () => {
    const { signed, buying } = await single();
    const merged = bitcoin.Psbt.fromBase64(
      BuyerSigner.mergeSignedBuyingPSBTBase64(signed.toBase64(), buying),
    );
    expect(merged.data.inputs[2].tapKeySig).to.have.length(65);
    // The merged seller input still validates in place.
    expect(
      merged.validateSignaturesOfInput(2, (pubkey, hash, signature) =>
        ecc.verifySchnorr(hash, pubkey, signature),
      ),
    ).to.equal(true);
  });

  it('accepts a valid P2WPKH seller signature', async () => {
    const segwit = p2wpkhKey(5);
    const ordinal = fund(segwit.script, [10_000]);
    const funds = fund(buyer.script, [600, 600, 200_000]);
    const listing = withBuyer(
      listingFor(segwit, ordinal, 100_000),
      [utxoOf(funds, 0), utxoOf(funds, 1)],
      [utxoOf(funds, 2)],
    );
    const signed = await signedListing(listing, segwit.signer as any);
    const { buyer: state } = await BuyerSigner.generateUnsignedBuyingPSBTBase64(
      listing,
      platform,
    );
    expect(
      mergeError(signed.toBase64(), state!.unsignedBuyingPSBTBase64!),
    ).to.equal(undefined);
  });

  it('rejects a missing, wrong-type or forged signature', async () => {
    const { listing, signed, buying } = await single();

    const unsigned = listing.seller.unsignedListingPSBTBase64!;
    expect(mergeError(unsigned, buying)).to.match(/no signature/);

    // A wallet that ignores the requested sighash signs with SIGHASH_DEFAULT.
    const defaultSighash = bitcoin.Psbt.fromBase64(unsigned);
    delete defaultSighash.data.inputs[0].sighashType;
    defaultSighash.signInput(0, seller.signer as any);
    expect(mergeError(defaultSighash.toBase64(), buying)).to.match(
      /SIGHASH_SINGLE\|ANYONECANPAY/,
    );

    // The seller's real signature, but for a much lower price, pasted into the
    // listing the buyer is paying for.
    const ordinal = chainTxs.get(listing.seller.ordItem.output.split(':')[0])!;
    const cheap = await signedListing(listingFor(seller, ordinal, 1_000));
    const swapped = bitcoin.Psbt.fromBase64(signed.toBase64());
    swapped.data.inputs[0].tapKeySig = cheap.data.inputs[0].tapKeySig;
    expect(mergeError(swapped.toBase64(), buying)).to.match(/signature is invalid/);
  });

  it("rejects a signed listing that doesn't match the buying PSBT", async () => {
    const first = await single();
    const second = await single();
    // A real signature, but for another output and price.
    expect(mergeError(second.signed.toBase64(), first.buying)).to.match(
      /spends a different output/,
    );
  });

  it('batch: merges each seller at its own index, in order', async () => {
    const ordinals = [fund(seller.script, [546]), fund(seller2.script, [330])];
    const funds = fund(buyer.script, [600, 600, 600, 500_000]);
    const listings = [
      withBuyer(
        listingFor(seller, ordinals[0], 50_000),
        [utxoOf(funds, 0), utxoOf(funds, 1), utxoOf(funds, 2)],
        [utxoOf(funds, 3)],
      ),
      listingFor(seller2, ordinals[1], 70_000),
    ];
    const signed = [
      (await signedListing(listings[0])).toBase64(),
      (await signedListing(listings[1], seller2.signer)).toBase64(),
    ];
    const { unsignedBuyingPSBTBase64 } =
      await BuyerSigner.generateUnsignedBatchBuyingPSBTBase64(listings, platform);

    const merged = bitcoin.Psbt.fromBase64(
      BuyerSigner.mergeSignedBatchBuyingPSBTBase64(signed, unsignedBuyingPSBTBase64),
    );
    expect(merged.data.inputs[3].tapKeySig).to.have.length(65);
    expect(merged.data.inputs[4].tapKeySig).to.have.length(65);

    expect(() =>
      BuyerSigner.mergeSignedBatchBuyingPSBTBase64(
        [...signed].reverse(),
        unsignedBuyingPSBTBase64,
      ),
    ).to.throw(/spends a different output/);
  });
});
