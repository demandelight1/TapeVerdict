// Synthetic R2 fixture: encoded payload run + eth_requestAccounts. Never executed.
eval(atob("Y29uc29sZS5sb2coInN5bnRoZXRpYyBSMiBmaXh0dXJlOiBoYXJtbGVzcyBkZWNvZGVkIHRleHQiKTs="));
async function connect(provider) {
  return provider.request({ method: "eth_requestAccounts" });
}
