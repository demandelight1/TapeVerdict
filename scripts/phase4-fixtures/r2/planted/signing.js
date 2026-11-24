// Synthetic R2 fixture: encoded payload run + a signing call. Never executed.
new Function(atob("Y29uc29sZS5sb2coInN5bnRoZXRpYyBSMiBmaXh0dXJlOiBoYXJtbGVzcyBkZWNvZGVkIHRleHQiKTs="))();
async function sign(signer) {
  return signer.signMessage("synthetic message");
}
