# msigner: Ordinals Atomic Swap PSBT Signer

> [!WARNING]
> **Deprecated. Do not use.** This package is no longer maintained and has known bugs that lose funds or misroute ordinals:
>
> - **Buyer overpays.** The seller's input value isn't counted in the buying PSBT (single and batch), so the buyer's change is short by the ordinal output's value, which goes to miners.
> - **Batch buy can misroute ordinals.** The consolidated dummy output is fixed at 600 sats per dummy instead of the dummies' real total. Dummies above 600 sats shift every later output, so a seller's inscription or rare sat can land in the wrong output, such as another seller's payment.
> - **No asset checks.** Dummy selection, payment selection and dummy creation don't check UTXOs for inscriptions, runes or rare sats, so a buyer's assets can be spent as payment.
> - **No merge verification.** The seller's signed input is copied into the buying PSBT without checking it matches the listing.
> - **Batch taker fee hard-coded.** The batch platform fee is fixed at 1% taker and ignores `takerFeeBp`.
>
> Existing versions stay installable but are marked deprecated on npm.

_This fork removes full-node dependency and process.env for more portable usage._ 

## Quick Start
- There is no quick start. It's a rabbit hole. There are many things you need to handle when building listing/purchase psbt.
- `npm i @jackieeth/msigner`, published at [NPM](https://www.npmjs.com/package/@jackieeth/msigner) and [Github](https://github.com/jackieeth/msigner)

## How to build this npm module
- `npm run build`
- `npm login` (need a NPM account)
- `npm publish --access public`

## Description

msigner is an open source Bitcoin Ordinals Partially Signed Bitcoin Transactions (PSBT) signer library. It supports atomic swap of the inscription and provides a simple and secure way to structure Bitcoin transactions for marketplaces.

## Features

msigner library comes packed with a variety of features that make it an ideal choice for anyone looking for a simple and secure way to sign Bitcoin transactions. Here are some of the key features that set msigner apart:

- **2-Dummy UTXO algorithm (Latest Design)**: The library leverages a 2-Dummy UTXO algorithm that provides maximal protection to the offset of the ordinals. As a convention of the ecosystem, it provides an utxo of the NFT at location offset `0` with postage 10k sats. This algorithm ensures that the transactions are secure and that the NFT will not be accidentally included as other programs’ dummy UTXOs, or burn into miner fees.
- **Seller-Buyer-friendly API**:
    - Protecting Buyer: The buyer signer API ensures that buyers are protected by allowing them to sign the whole PSBT without needing to know the seller signatures. This means that the buyer can create a `sighash_all` transaction without revealing any information about the seller's signature, at the same time, the buyer can verify that the trackable sat is sending towards the correct location. As a result, the buyer can be confident that their interests are protected throughout the transaction process.
    - Protecting Seller: The seller signer API makes sure that the seller signature is not broadcasted, it is possible to change the price and cancel listings in a trust-minimized world. Since the marketplace platform can combine the seller’s `sighash_single|anyonecanpay` with the buyer’s `sighash_all` signatures, parties involved do not need to trust each other, rather they can rely on leveraging the wallets to **verify** the PSBT correctly.
- **Trust-minimized PSBT combining**: The library makes combining PSBT trust-minimized and requires 0 communication from the seller and buyer. This feature ensures that the transaction is secure and that the parties involved can trust each other without the need of further communication. The combined PSBT can be processed with mempool acceptance tests.
- **Wide range of wallets support**: msigner is targeting the browser-extension-type of wallets. `Hiro`, `Xverse`, `Unisats` are fully supported with P2SH, P2WPKH, P2TR inputs.
- Support maker/taker fees in % (`1` = `1%`).
- Support dynamic bitcoin network fee with the selection of `fastestFee`, `halfHourFee`, `hourFee`, `minimumFee`.
- Support different address to receive NFTs and Fund for both the seller and the buyer signer.
- Support custom OP_RETURN text in TX

## How it works

<img width="600" src="https://github.com/user-attachments/assets/8a806411-d0aa-4b78-9378-6eda688ec45a" />

As a seller:
- Sign a single PSBT using the `SIGHASH_SINGLE | ANYONECANPAY`

As a buyer:
- Sign a full PSBT using the `SIGHASH_DEFAULT` with all the information available to the buyer, except the seller signature (i.e. finalScriptWitness).

As a platform combiner
- Verify seller signature
- Verify buyer signature
- Merge seller and buyer signatures
- Finalize and run mempool acceptance test
- Broadcast the tx

## Development

msigner is supposed to be used a dependency in any nodejs environment.
To develop msigner, simply clone the repository and follow these steps:

1. Install the required dependencies by running `npm install`.
2. Build the library by running `npm run build`.
3. Run the tests to ensure everything is working correctly by running `npm test`. More unit tests are coming!

## License
Apache 2.0
