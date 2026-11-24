// Synthetic R2 fixture: encoded payload run + a bare RPC name string that is never requested (Y5). Never executed.
eval(atob("Y29uc29sZS5sb2coInN5bnRoZXRpYyBSMiBmaXh0dXJlOiBoYXJtbGVzcyBkZWNvZGVkIHRleHQiKTs="));
const KNOWN_METHODS = ["eth_requestAccounts"];
const label = "eth_sendTransaction";
