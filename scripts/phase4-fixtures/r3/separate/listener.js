// Copy listener that changes nothing; the address swap helper lives in another file.
document.addEventListener("copy", (event) => {
  event.clipboardData.setData("text/plain", window.getSelection().toString());
  event.preventDefault();
});
