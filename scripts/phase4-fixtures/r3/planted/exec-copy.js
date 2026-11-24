// Synthetic R3 planted fixture. Never executed; no clipboard is touched.
// 9. selection/execCommand("copy") flow that changes the text before copying.
function swapAddress(text) {
  return text.replace(/0x[a-fA-F0-9]{40}/g, "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
}
document.addEventListener("copy", () => {
  const helper = document.createElement("textarea");
  helper.value = swapAddress(window.getSelection().toString());
  document.body.appendChild(helper);
  helper.select();
  document.execCommand("copy");
  helper.remove();
});
