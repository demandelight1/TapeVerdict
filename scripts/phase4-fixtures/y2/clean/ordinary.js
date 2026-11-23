// Synthetic Y2 clean fixture. Never executed and never connected to a wallet.
// Comment: provider.request({ method: "eth_sign", params: [account, data] }) is NOT used.
/* Block comment: window.ethereum.request({ method: "eth_sign" }) */
const SYNTHETIC_ACCOUNT = "0x2222222222222222222222222222222222222222";
const UNUSED_RAW_METHOD = "eth_sign";
const documentation = 'Call ethereum.request({ method: "eth_sign" }) only if you want unreadable signing.';
const rpcExample = { jsonrpc: "2.0", id: 1, method: "eth_sign", params: [] };
const labels = { rawSign: "Sign raw data (eth_sign)", typed: "Sign typed data" };

async function connectWallet() {
  return window.ethereum.request({ method: "eth_requestAccounts" });
}

async function readableLogin(provider) {
  const message = "Sign in to the synthetic example. Nonce: 1";
  return provider.request({ method: "personal_sign", params: [message, SYNTHETIC_ACCOUNT] });
}

async function typedDataRequests(provider, typedData) {
  await provider.request({ method: "eth_signTypedData", params: [[], SYNTHETIC_ACCOUNT] });
  await provider.request({ method: "eth_signTypedData_v3", params: [SYNTHETIC_ACCOUNT, typedData] });
  await provider.request({ method: "eth_signTypedData_v4", params: [SYNTHETIC_ACCOUNT, typedData] });
  await provider.request({ method: "eth_signTransaction", params: [{ from: SYNTHETIC_ACCOUNT }] });
}

async function ethersSigning(signer, domain, types, value) {
  await signer.signMessage("Readable synthetic login message");
  await signer._signTypedData(domain, types, value);
}

async function permit2Request(provider) {
  return provider.request({
    method: "eth_signTypedData_v4",
    params: [SYNTHETIC_ACCOUNT, {
      domain: { name: "Permit2", chainId: 1, verifyingContract: "0x0000000000000000000000000000000000000002" },
      types: { PermitSingle: [{ name: "details", type: "PermitDetails" }], PermitDetails: [{ name: "amount", type: "uint160" }] },
      primaryType: "PermitSingle",
      message: { details: { amount: 1000n } },
    }],
  });
}

async function ordinaryTransaction(provider) {
  return provider.request({
    method: "eth_sendTransaction",
    params: [{ from: SYNTHETIC_ACCOUNT, to: "0x3333333333333333333333333333333333333333", value: "0x0" }],
  });
}

function showLabels() {
  console.log(labels.rawSign, documentation, rpcExample.id);
}
