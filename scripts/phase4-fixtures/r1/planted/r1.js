// Synthetic R1 planted fixture. Never executed, rendered or submitted.
const form = document.getElementById("restore-form");

function addPrivateKeyField() {
  const keyInput = document.createElement("input");
  keyInput.type = "password";
  keyInput.setAttribute("placeholder", "私钥");
  form.appendChild(keyInput);
}

function addWordGrid(container) {
  for (let index = 0; index < 12; index++) {
    const wordInput = document.createElement("input");
    wordInput.placeholder = `Word ${index + 1}`;
    wordInput.autocomplete = "off";
    container.appendChild(wordInput);
  }
}

function RestoreForm({ phrase, setPhrase }) {
  return jsx("form", {
    children: jsx("textarea", { placeholder: "Secret recovery phrase", value: phrase, onChange: setPhrase }),
  });
}

function renderMnemonicPrompt(target) {
  target.innerHTML = '<label for="m">Enter your mnemonic</label><input id="m" type="text">';
}
