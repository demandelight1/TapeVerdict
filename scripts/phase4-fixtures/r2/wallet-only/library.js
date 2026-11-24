// Synthetic R2 fixture: wallet library, no obfuscation. Never executed.
import { createWalletClient, custom } from "viem";
export const client = createWalletClient({ transport: custom(window.ethereum) });
