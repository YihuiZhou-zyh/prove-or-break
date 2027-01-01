// The operator's wallet (EIP-1193). Only the wallet signs; this page never sees a key.
import { getAddress } from 'viem';
import { walletChain } from './chain.js';

/** Calls back with the list of wallets whenever it changes. EIP-6963 first, window.ethereum as a fallback. */
export function discoverWallets(onChange, win = window) {
  const found = new Map();
  const list = () => {
    const out = [...found.values()];
    if (win.ethereum?.request && !out.some((w) => w.provider === win.ethereum)) out.push({ id: 'injected', name: '浏览器内置钱包', provider: win.ethereum });
    return out;
  };
  win.addEventListener('eip6963:announceProvider', (e) => {
    const { info, provider } = e.detail ?? {};
    if (typeof info?.uuid !== 'string' || typeof provider?.request !== 'function') return;
    found.set(info.uuid, { id: info.uuid, name: String(info.name ?? '未命名钱包').slice(0, 40), rdns: String(info.rdns ?? '').slice(0, 60), provider });
    onChange(list());
  });
  win.dispatchEvent(new Event('eip6963:requestProvider'));
  onChange(list());
  return list;
}

const first = (accounts) => (Array.isArray(accounts) && typeof accounts[0] === 'string' ? getAddress(accounts[0]) : null);
export const walletAccount = async (p) => first(await p.request({ method: 'eth_accounts' }));
export const walletChainId = async (p) => Number(BigInt(await p.request({ method: 'eth_chainId' })));
export const connect = async (p) => first(await p.request({ method: 'eth_requestAccounts' }));

/** Ask the wallet to switch, and to add the network when it does not know it. */
export async function switchChain(provider, deployment) {
  const params = walletChain(deployment);
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: params.chainId }] });
  } catch (e) {
    const code = e?.code ?? e?.data?.originalError?.code;
    if (code !== 4902 && code !== -32603) throw e;
    await provider.request({ method: 'wallet_addEthereumChain', params: [params] });
  }
}
