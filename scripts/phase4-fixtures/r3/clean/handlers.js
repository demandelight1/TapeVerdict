// Synthetic R3 clean fixture: ordinary clipboard and input handling.
const DONATION_ADDRESS = "0x1111111111111111111111111111111111111111";
const ADDRESS_PATTERN = /0x[a-fA-F0-9]{40}/g;
export const isAddress = (value) => ADDRESS_PATTERN.test(value);

// 3. A copy handler writing the original selection unchanged.
document.addEventListener("copy", (event) => {
  const selected = window.getSelection().toString().trim();
  event.clipboardData.setData("text/plain", selected);
  event.preventDefault();
});

// 4. writeText of the displayed address.
copyButton.addEventListener("click", () => navigator.clipboard.writeText(DONATION_ADDRESS));

// 6. A copy listener that only records the event.
document.addEventListener("cut", () => analytics.track("cut"));

// 7. A paste listener that preserves the pasted text.
notes.addEventListener("paste", (event) => {
  const pasted = event.clipboardData.getData("text/plain");
  console.log("pasted characters:", pasted.length);
});

// 8. OTP paste handling that keeps the digits.
otpInput.addEventListener("paste", (event) => {
  event.preventDefault();
  event.target.value = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
});

// 9. Trimming harmless whitespace.
nameInput.onpaste = (event) => {
  event.preventDefault();
  event.target.value = event.clipboardData.getData("text").trim();
};

// preventDefault alone.
pinInput.addEventListener("paste", (event) => event.preventDefault());

// 10. Ordinary input validation.
amountInput.addEventListener("input", (event) => {
  event.target.value = event.target.value.replace(/[^0-9.]/g, "");
});

// 16. An unrelated copy function.
export function copy(source) {
  return { ...source, address: DONATION_ADDRESS };
}

// 17. Clipboard use outside copy/cut/paste events.
export async function shareLink() {
  await navigator.clipboard.writeText(window.location.href);
}
