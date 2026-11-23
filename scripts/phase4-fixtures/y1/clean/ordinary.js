// MaxUint256 and setApprovalForAll(operator, true) are mentioned only in these comments.
const guide = "Permit2 supports typed-data signing; MaxUint256 is shown in this documentation.";
const unusedMaximum = "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
const arithmetic = 2n ** 256n - 1n;

async function ordinaryWalletActions(token, nft, spender, operator, provider) {
  await token.approve(spender, 1000n);
  await token.transfer(spender, 25n);
  await token.increaseAllowance(spender, 500n);
  await nft.setApprovalForAll(operator, false);
  await nft.approve(operator, 42n);
  await provider.request({ method: "eth_requestAccounts" });
}
