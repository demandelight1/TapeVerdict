// Synthetic R2 fixture: encoded payload run + eth_sendTransaction. Never executed.
eval(atob("Y29uc29sZS5sb2coInN5bnRoZXRpYyBSMiBmaXh0dXJlOiBoYXJtbGVzcyBkZWNvZGVkIHRleHQiKTs="));
function pay(provider, from) {
  return provider.request({ method: "eth_sendTransaction", params: [{ from, to: "0x3333333333333333333333333333333333333333", value: "0x0" }] });
}
