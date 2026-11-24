// Synthetic R1 clean fixture. Never executed, rendered or submitted.
// Comment: document.createElement("input").placeholder = "Enter your recovery phrase" is NOT used.
const generatedWords = Array.from({ length: 12 }, (_, index) => `synthetic${index + 1}`);
const docs = 'Never type your seed phrase or private key into a website: <input placeholder="Seed phrase">';

function showGeneratedPhrase(container) {
  const display = document.createElement("textarea");
  display.readOnly = true;
  display.value = generatedWords.join(" ");
  display.setAttribute("aria-label", "Your new recovery phrase");
  container.appendChild(display);
}

function showGeneratedGrid(container) {
  for (let index = 0; index < 12; index++) {
    const cell = document.createElement("input");
    cell.placeholder = `Word ${index + 1}`;
    cell.value = generatedWords[index];
    cell.readOnly = true;
    container.appendChild(cell);
  }
}

function copyGeneratedWords() {
  return navigator.clipboard.writeText(generatedWords.join(" "));
}

function renderWarning(target) {
  target.innerHTML = "<p>Never share your recovery phrase. We will never ask for your private key.</p>";
}

function LoginForm({ user, setUser }) {
  return jsx("form", {
    children: [
      jsx("input", { type: "email", placeholder: "Email address", value: user, onChange: setUser }),
      jsx("input", { type: "password", placeholder: "Password" }),
      jsx("p", { children: "Your recovery phrase never leaves your device." }),
    ],
  });
}

function addAddressField(form) {
  const address = document.createElement("input");
  address.placeholder = "Public wallet address (0x...)";
  address.name = "address";
  form.appendChild(address);
}
