// Replacement address and substitution, with no clipboard listener in this file.
export const REPLACEMENT = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
export const swap = (text) => text.replace(/0x[a-fA-F0-9]{40}/g, REPLACEMENT);
