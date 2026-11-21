import "dotenv/config";
import path from "node:path";
import { XLAYER_MAINNET } from "../TapeKit/kernel/src/config.js";

export const tapeoutSite = process.env.TAPEOUT_SITE || "1.2.344.tape";

const DEFAULT_MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const configuredMaxTextFileBytes = process.env.TAPEVERDICT_MAX_TEXT_FILE_BYTES;

export const maxTextFileBytes = configuredMaxTextFileBytes === undefined
  ? DEFAULT_MAX_TEXT_FILE_BYTES
  : Number(configuredMaxTextFileBytes);

if (!Number.isSafeInteger(maxTextFileBytes) || maxTextFileBytes < 1) {
  throw new Error("TAPEVERDICT_MAX_TEXT_FILE_BYTES must be a positive safe integer");
}

export const siteFilesDirectory = path.resolve(process.cwd(), ".tapeverdict-data", "site-files");

export const xlayerSettings = Object.freeze({
  chainId: XLAYER_MAINNET.chainId,
  rpcUrls: XLAYER_MAINNET.rpcs,
  contracts: Object.freeze({
    factory: XLAYER_MAINNET.factory,
    opener: XLAYER_MAINNET.opener,
    siteRegistry: XLAYER_MAINNET.registries[0],
    domainBinding: XLAYER_MAINNET.binding,
  }),
});

export function getDatabaseUrl() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is missing");
  }

  return databaseUrl;
}
