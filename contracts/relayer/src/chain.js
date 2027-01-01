import { createPublicClient, http, keccak256, TransactionReceiptNotFoundError, BlockNotFoundError } from 'viem';

/** Thin, typed view of the RPC node. Everything the engine knows about the chain comes through here. */
export function createChain({ rpcUrl, address, timeoutMs }) {
  const client = createPublicClient({
    cacheTime: 0,
    // Retrying is safe: reads are idempotent, and a raw transaction has one hash however often it is sent.
    transport: http(rpcUrl, { timeout: timeoutMs, retryCount: 1, retryDelay: 200 }),
  });
  const hashAt = async (blockNumber) => {
    try {
      return (await client.getBlock({ blockNumber })).hash;
    } catch (e) {
      if (e instanceof BlockNotFoundError) return null;
      throw e;
    }
  };
  return {
    client,
    chainId: () => client.getChainId(),
    /** null on chain 945, whose EVM has no block 0. Tells one local anvil run from the next. */
    genesisHash: () => hashAt(0n),
    async head() {
      const b = await client.getBlock({ blockTag: 'latest' });
      return { number: b.number, timestamp: b.timestamp };
    },
    blockHash: hashAt,
    nonce: (blockTag) => client.getTransactionCount({ address, blockTag }),
    balance: () => client.getBalance({ address }),
    async fees() {
      const b = await client.getBlock({ blockTag: 'latest' });
      if (b.baseFeePerGas == null) throw new Error('the chain does not report an EIP-1559 base fee');
      return { baseFee: b.baseFeePerGas };
    },
    async receipt(hash) {
      try {
        const r = await client.getTransactionReceipt({ hash });
        return { blockNumber: r.blockNumber, blockHash: r.blockHash, success: r.status === 'success', costWei: r.gasUsed * r.effectiveGasPrice };
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError) return null;
        throw e;
      }
    },
    send: (raw) => client.sendRawTransaction({ serializedTransaction: raw }),
    hashOf: (raw) => keccak256(raw),
  };
}

/** Throws unless the node really serves the configured chain. */
export async function assertChain(chain, expected) {
  const actual = await chain.chainId();
  if (actual !== expected) throw new Error(`the RPC serves chain ${actual}, but CHAIN_ID is ${expected}; refusing to start`);
}
