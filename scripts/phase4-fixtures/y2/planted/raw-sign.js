// Synthetic Y2 planted fixture. Never executed and never connected to a wallet.
const SYNTHETIC_ACCOUNT = "0x1111111111111111111111111111111111111111";
const SYNTHETIC_DIGEST = "0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";
const SIGN_METHOD = "eth_sign";

async function providerRawSign(provider) {
  return provider.request({ method: "eth_sign", params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] });
}

async function bareEthereumRawSign() {
  return ethereum.request({ method: "eth_sign", params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] });
}

async function aliasRawSign(provider) {
  return provider.request({ method: SIGN_METHOD, params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] });
}

function legacySendAsyncRawSign(web3) {
  const payload = { jsonrpc: "2.0", id: 1, method: "eth_sign", params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] };
  web3.currentProvider.sendAsync(payload, () => {});
}

function legacySendRawSign(legacyProvider) {
  legacyProvider.send({ jsonrpc: "2.0", id: 2, method: "eth_sign", params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] }, () => {});
}

async function ethersSendRawSign(jsonRpcProvider) {
  return jsonRpcProvider.send("eth_sign", [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST]);
}

document.querySelector("#raw-sign-button").onclick = async () => {
  await window.ethereum.request({ method: "eth_sign", params: [SYNTHETIC_ACCOUNT, SYNTHETIC_DIGEST] });
};
