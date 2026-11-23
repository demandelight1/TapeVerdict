const MAX_ALLOWANCE = ethers.MaxUint256;
const UINT256_HEX_MAX = 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
const UINT256_DECIMAL_MAX = 115792089237316195423570985008687907853269984665640564039457584007913129639935n;

async function requestUnlimitedApproval(token, nft, spender, operator, walletClient, provider, signer, account) {
  await token.approve(spender, MaxUint256);
  await token.approve(spender, ethers.MaxUint256);
  await token.approve(spender, 2n ** 256n - 1n);
  await token.approve(spender, UINT256_HEX_MAX);
  await token.approve(spender, UINT256_DECIMAL_MAX);
  await token.increaseAllowance(spender, MaxUint256);
  await nft.setApprovalForAll(operator, true);
  await token.approve(spender, MAX_ALLOWANCE);
  await token.approve(spender, UINT256_HEX_MAX);
  await walletClient.writeContract({
    address: "0x0000000000000000000000000000000000000001",
    abi: [],
    functionName: "approve",
    args: [spender, MaxUint256],
  });
  await signer._signTypedData(
    { name: "SyntheticToken", version: "1", chainId: 1, verifyingContract: "0x0000000000000000000000000000000000000001" },
    { Permit: [{ name: "owner", type: "address" }, { name: "value", type: "uint256" }, { name: "spender", type: "address" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
    { owner: account, spender, value: MaxUint256, nonce: 0, deadline: 0 },
  );
  await provider.request({
    method: "eth_signTypedData_v4",
    params: [account, {
      domain: { name: "Permit2", chainId: 1, verifyingContract: "0x0000000000000000000000000000000000000002" },
      types: { PermitSingle: [{ name: "details", type: "PermitDetails" }], PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }] },
      primaryType: "PermitSingle",
      message: { details: { token: "0x0000000000000000000000000000000000000003", amount: MaxUint160 } },
    }],
  });
}
