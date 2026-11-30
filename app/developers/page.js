import Link from "next/link";
import { connection } from "next/server";
import { getT } from "../../lib/web/lang.js";
import { BADGE_CACHE, JSON_CACHE } from "../../lib/web/public-api.js";
import { limitsFromEnv } from "../../lib/web/rate-limit.js";
import { RatingBadge, Rich } from "../_components/ui.js";

export async function generateMetadata() {
  const t = await getT();
  return { title: t("dev.meta") };
}

// Representative responses, shortened. Field names and types are the contract.
// The list example is taken from a real response on 2026-11-26. The report
// example is illustrative (a placeholder site, not a real report) so that it
// can show every field, including the Phase 9 ones (source, derived,
// payloadGraph, derivedContent, usesWallet.capability/unresolved), whose
// shapes follow lib/web/public-api.js (scripts/phase9-web.test.js).
const LIST_EXAMPLE = `{
  "version": 1,
  "total": 126,
  "page": 1,
  "perPage": 50,
  "totalPages": 3,
  "filters": { "rating": null, "chain": null },
  "counts": { "all": 126, "GREEN": 40, "YELLOW": 12, "RED": 0, "GREY": 65, "NOT_CHECKED": 9 },
  "sites": [
    {
      "address": "1.2.401.tape",
      "name": "数字进化 · 在线对战",
      "chain": 196,
      "chainName": "X Layer",
      "active": true,
      "rating": "GREEN",
      "checked": true,
      "meaning": "No danger signs found.",
      "lastChecked": "2026-11-25T18:54:11.800Z",
      "links": {
        "report": "/api/v1/sites/1.2.401.tape",
        "badge": "/api/v1/badge/1.2.401.tape.svg",
        "page": "/site/1.2.401.tape"
      }
    }
  ]
}`;

const REPORT_EXAMPLE = `{
  "version": 1,
  "site": { "address": "1.2.123456.tape", "name": "Example Site", "chain": 196,
            "chainName": "X Layer", "active": true, "description": null, "links": { … } },
  "rating": {
    "value": "YELLOW", "checked": true, "meaning": "Be careful.",
    "detail": "At least one caution sign was found. …",
    "reason": "Be careful. 7 YELLOW danger signs found.",
    "automatic": "YELLOW", "reviewedByHand": false, "override": null
  },
  "findingCount": 7,
  "findings": [
    { "checkId": "Y2", "level": "YELLOW",
      "reason": "This site can ask your wallet to sign data you cannot read.",
      "file": "assets/app-3f9c21.js",
      "evidence": "assets/app-3f9c21.js:1:224038 Raw eth_sign wallet request …",
      "source": "file", "derived": null },
    { "checkId": "Y1", "level": "YELLOW",
      "reason": "This site can ask for permission to spend unlimited tokens or all of your NFTs.",
      "file": "bundle.tpk",
      "evidence": "main.js:2:15 approve(router, 2n ** 256n - 1n)",
      "source": "derived",
      "derived": { "unitId": "dc_c146ceb890186d5d4862", "unitListed": true, "logicalPath": "main.js", "line": 2, "column": 15 } }
  ],
  "olderFindingCount": 0,
  "facts": {
    "usesWallet":   { "status": "YES", "note": null, "evidenceCount": 20, "evidence": [ … ],
                      "capabilityCount": 1, "capability": [ { "file": "bundle.tpk", "line": 1, "kind": "wallet-sdk", "detail": "…" } ],
                      "unresolvedCount": 0, "unresolved": [],
                      "definitions": { "YES": "YES: the site's own code accesses a wallet account …",
                                       "NO": "NO: the inspection was complete, …", "UNKNOWN": "UNKNOWN: …",
                                       "capability": "Wallet capability alone does not establish wallet use. …" } },
    "fullyOnChain": { "status": "UNKNOWN", "note": "Some external URLs could not be classified statically",
                      "evidenceCount": 20, "evidence": [ … ] },
    "files": { "listed": 17, "listedBytes": 2864446, "checked": 16, "checkedBytes": 2863286,
               "mediaSkipped": 1, "otherBinarySkipped": 0, "binarySkipped": 1,
               "notInspected": { "executable": 0, "archive": 0, "compressed": 0, "obsolete": 0 },
               "notChecked": 0, "byStatus": { "INSPECTED_DECOMPRESSED": 1, "SKIPPED_MEDIA": 1, "VERIFIED": 15 } }
  },
  "inspection": { "status": "COMPLETE", "complete": true, "problemCount": 0, "problems": [] },
  "payloadGraph": { "status": "COMPLETE", "complete": true, "reasonCount": 0, "reasons": [],
                    "applicationNodes": 1, "uninspectedApplicationNodes": 0,
                    "derivedInspection": { "files": 1, "completeFiles": 1, "currentUnits": 2 } },
  "derivedContent": {
    "unitCount": 2, "shown": 2, "truncated": false,
    "units": [
      { "unitId": "dc_c146ceb890186d5d4862",
        "originalFile": { "path": "bundle.tpk", "onChainFingerprint": "0xbbbb…" },
        "logicalPath": "main.js", "format": "js",
        "derivedSha256": "0xdddd…", "derivedBytes": 9120,
        "derivation": ["tapepack-entry"], "verificationBasis": "entry-of-verified-container",
        "inspection": { "status": "COMPLETE", "complete": true,
                        "checks": [ { "checkId": "R1", "status": "COMPLETE", "findingCount": 0 }, … ] },
        "provenance": { "container": "bundle.tpk", "entry": "main.js", "parents": [ "index.html" ], "parentCount": 1,
                        "rootPaths": [ [ "index.html", "bundle.tpk", "main.js" ] ], "rootPathCount": 1, "truncated": false },
        "findingCount": 1,
        "findings": [ { "checkId": "Y1", "level": "YELLOW", "reason": "…", "line": 2, "column": 15,
                        "evidence": "approve(router, 2n ** 256n - 1n)" } ],
        "findingsTruncated": false }
    ],
    "integrity": { "status": "VERIFIED", "filesVerified": 1, "filesFailed": 0, "unitsOmitted": 0, "findingsOmitted": 0,
                   "notCountedUnits": 0, "notCountedFindings": 0, "unverifiedUnits": 0, "unverifiedFindings": 0,
                   "redCounted": 0, "redShown": 0, "redDetailsSuppressed": 0, "snapshotTruncated": false }
  },
  "lastChanged": "2026-11-18T22:42:08.920Z",
  "lastChecked": "2026-11-25T18:58:12.933Z"
}`;

const ERROR_EXAMPLE = `HTTP/1.1 404 Not Found
{ "error": { "code": "not_found", "message": "TapeVerdict has no record of 1.2.999999.tape on X Layer.",
             "address": "1.2.999999.tape" } }

HTTP/1.1 400 Bad Request
{ "error": { "code": "invalid_address", "message": "That looks like a TapeOut address, but it is not valid." } }`;


export default async function Developers() {
  await connection(); // show the limits this server actually runs with
  const t = await getT();
  const limits = limitsFromEnv();
  const limitExample = `HTTP/1.1 429 Too Many Requests
Retry-After: 37
RateLimit-Limit: ${limits.perClient}
RateLimit-Remaining: 0
RateLimit-Reset: 37

{ "error": { "code": "rate_limited", "message": "Too many requests. Please wait 37 seconds and try again.", "retryAfter": 37 } }`;
  const jsonSeconds = JSON_CACHE.match(/max-age=(\d+)/)[1];
  const badgeMinutes = Math.round(Number(BADGE_CACHE.match(/max-age=(\d+)/)[1]) / 60);

  return (
    <article className="docs" aria-labelledby="docs-title">
      <h1 id="docs-title" className="page-title">{t("dev.title")}</h1>
      <p className="intro">{t("dev.intro")}</p>

      <section className="report-section" aria-labelledby="endpoints">
        <h2 id="endpoints">{t("dev.links.title")}</h2>
        <div className="table-wrap">
          <table className="docs-table">
            <thead><tr><th scope="col">{t("dev.col.link")}</th><th scope="col">{t("dev.col.returns")}</th></tr></thead>
            <tbody>
              <tr><td><code>GET /api/v1/sites</code></td><td>{t("dev.links.list")}</td></tr>
              <tr><td><code>GET /api/v1/sites/{"{address}"}</code></td><td>{t("dev.links.report")}</td></tr>
              <tr><td><code>GET /api/v1/badge/{"{address}"}.svg</code></td><td>{t("dev.links.badge")}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="muted small"><Rich t={t} k="dev.links.address" values={{ address: <code>{"{address}"}</code> }} /></p>
      </section>

      <section className="report-section" aria-labelledby="results">
        <h2 id="results">{t("dev.results.title")}</h2>
        <div className="table-wrap">
          <table className="docs-table">
            <thead><tr><th scope="col"><code>{t("dev.col.rating")}</code></th><th scope="col">{t("dev.col.meaning")}</th></tr></thead>
            <tbody>
              {["GREEN", "YELLOW", "RED", "GREY"].map((key) => (
                <tr key={key}><td><RatingBadge t={t} rating={key} size="sm" /> <code>{key}</code></td><td>{t(`rating.meaning.${key}`)}</td></tr>
              ))}
              <tr><td><RatingBadge t={t} rating="NOT_CHECKED" size="sm" /> <code>NOT_CHECKED</code></td><td>{t("dev.notChecked")}</td></tr>
            </tbody>
          </table>
        </div>
        <ul className="reasons">
          {["green", "grey", "notChecked", "facts", "wallet", "files", "inspection", "graph", "derived", "integrity", "hashes", "override"].map((key) => <li key={key}>{t(`dev.rule.${key}`)}</li>)}
        </ul>
      </section>

      <section className="report-section" aria-labelledby="list">
        <h2 id="list">{t("dev.list.title")}</h2>
        <p><code>GET /api/v1/sites?page=1&amp;perPage=50</code></p>
        <ul className="reasons">
          {["perPage", "filters", "total", "order"].map((key) => <li key={key}>{t(`dev.list.${key}`)}</li>)}
        </ul>
        <pre className="code-block"><code>{LIST_EXAMPLE}</code></pre>
      </section>

      <section className="report-section" aria-labelledby="report">
        <h2 id="report">{t("dev.report.title")}</h2>
        <p><code>GET /api/v1/sites/1.2.123456.tape</code></p>
        <p className="muted small">{t("dev.report.illustrative")}</p>
        <pre className="code-block"><code>{REPORT_EXAMPLE}</code></pre>
        <p>{t("dev.report.errors")}</p>
        <pre className="code-block"><code>{ERROR_EXAMPLE}</code></pre>
        <p className="muted small">{t("dev.report.untrusted")}</p>
      </section>

      <section className="report-section" aria-labelledby="badge">
        <h2 id="badge">{t("dev.badge.title")}</h2>
        <p>{t("dev.badge.text")}</p>
        <p><Link href="/badge">{t("dev.badge.owners")}</Link></p>
      </section>

      <section className="report-section" aria-labelledby="limits">
        <h2 id="limits">{t("dev.limits.title")}</h2>
        <p>{t("dev.limits.text", { perClient: limits.perClient, window: limits.windowSeconds, global: limits.global })}</p>
        <pre className="code-block"><code>{limitExample}</code></pre>
        <p className="muted small">{t("dev.limits.badge")}</p>
      </section>

      <section className="report-section" aria-labelledby="updates">
        <h2 id="updates">{t("dev.updates.title")}</h2>
        <ul className="reasons">
          <li>{t("dev.updates.scans")}</li>
          <li>{t("dev.updates.cache", { json: jsonSeconds, badge: badgeMinutes })}</li>
          <li>{t("dev.updates.cors")}</li>
          <li>{t("dev.updates.stable")}</li>
          <li>{t("dev.updates.english")}</li>
        </ul>
        <p><a href="/api-demo.html">{t("dev.demo")}</a></p>
      </section>
    </article>
  );
}
