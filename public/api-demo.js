// Stand-in for an outside app: reads one rating through the public link only.
// Every value is inserted with textContent, never as HTML. The language
// follows the TapeVerdict site's tv_lang cookie and can be switched here.
// The API response itself is always English; only this page's text changes.
(function () {
  "use strict";
  var TEXT = {
    en: {
      title: "Public link test page",
      intro: "This page is a stand-in for another app. It has no database access: it only calls TapeVerdict's public link GET /api/v1/sites/{address} from the browser and shows what comes back.",
      address: "Site address", server: "TapeVerdict server (leave empty for this one)", show: "Show rating",
      prompt: "Enter an address and press \"Show rating\".", loading: "Loading…", request: "Request: GET ",
      unreachable: "Could not reach TapeVerdict.", unreachableHint: "Check the server address and try again.",
      notFound: "Site not found", invalid: "Invalid address", limited: "Too many requests", error: "Error",
      unexpected: "Unexpected response (HTTP {status}).", notChecked: "Not checked",
      site: "Site", chain: "Chain", findings: "Findings", wallet: "Uses a wallet", onchain: "Fully on-chain",
      check: "Check", reviewed: "Reviewed by hand", lastChecked: "Last checked", yes: "yes", no: "no", never: "never",
      graph: "Payload graph", graphNone: "not recorded", derived: "Decompressed units checked",
      derivedFindings: "Findings in decompressed or embedded content", inside: "inside", line: "line",
      meaning: { GREEN: "No danger signs found.", YELLOW: "Be careful.", RED: "Dangerous.", GREY: "Could not check.", NOT_CHECKED: "Not yet checked." },
    },
    zh: {
      title: "公开接口测试页面",
      intro: "本页面模拟另一个应用。它无法访问数据库，只会在浏览器中调用 TapeVerdict 的公开接口 GET /api/v1/sites/{address}，并显示返回的内容。",
      address: "网站地址", server: "TapeVerdict 服务器（留空则使用本服务器）", show: "显示评级",
      prompt: "请输入地址并点击“显示评级”。", loading: "正在加载…", request: "请求：GET ",
      unreachable: "无法连接 TapeVerdict。", unreachableHint: "请检查服务器地址后重试。",
      notFound: "未找到网站", invalid: "地址无效", limited: "请求过多", error: "错误",
      unexpected: "意外的响应（HTTP {status}）。", notChecked: "未检查",
      site: "网站", chain: "链", findings: "检查结果", wallet: "使用钱包", onchain: "完全上链",
      check: "检查", reviewed: "人工复核", lastChecked: "最近检查", yes: "是", no: "否", never: "从未",
      graph: "载荷图", graphNone: "未记录", derived: "已检查的解压单元",
      derivedFindings: "解压或嵌入内容中的检查结果", inside: "位于", line: "行",
      meaning: { GREEN: "未发现危险迹象。", YELLOW: "请小心。", RED: "危险。", GREY: "无法检查。", NOT_CHECKED: "尚未检查。" },
    },
  };
  var FACT = { zh: { YES: "是", NO: "否", UNKNOWN: "未知", COMPLETE: "完整", INCOMPLETE: "不完整", NOT_CHECKED: "未检查", PARTIAL: "不完整", NOT_RUN: "未追踪" } };
  var DERIVED_SHOWN = 5;
  // English unless this TapeVerdict server offers Chinese (its release gate is
  // open); the switch stays hidden otherwise.
  var lang = "en";
  var langNav = document.getElementById("lang-nav");
  langNav.hidden = true;
  var form = document.getElementById("form");
  var result = document.getElementById("result");
  var source = document.getElementById("source");
  var last = null;
  var params = new URLSearchParams(location.search);
  if (params.get("address")) document.getElementById("address").value = params.get("address");
  if (params.get("api")) document.getElementById("api").value = params.get("api");

  function t(key) { return TEXT[lang][key]; }
  function fact(value) { return (FACT[lang] && FACT[lang][value]) || value; }

  function applyLanguage() {
    document.documentElement.lang = lang === "zh" ? "zh-Hans" : "en";
    document.querySelectorAll("[data-i18n]").forEach(function (node) { node.textContent = t(node.getAttribute("data-i18n")); });
    document.querySelectorAll("#lang-nav a").forEach(function (link) {
      if (link.getAttribute("data-lang") === lang) link.setAttribute("aria-current", "true"); else link.removeAttribute("aria-current");
    });
    if (last) render(last);
  }

  document.querySelectorAll("#lang-nav a").forEach(function (link) {
    link.addEventListener("click", function (event) {
      event.preventDefault();
      lang = link.getAttribute("data-lang") === "zh" ? "zh" : "en";
      document.cookie = "tv_lang=" + lang + "; Path=/; Max-Age=31536000; SameSite=Lax";
      applyLanguage();
    });
  });

  function el(tag, text, className) {
    var node = document.createElement(tag);
    if (text != null) node.textContent = String(text);
    if (className) node.className = className;
    return node;
  }

  function show(nodes, isError) {
    result.replaceChildren.apply(result, nodes);
    result.className = isError ? "card error" : "card";
    result.setAttribute("data-state", isError ? "error" : "ok");
  }

  function render(outcome) {
    if (outcome.kind === "unreachable") { show([el("strong", t("unreachable")), el("p", t("unreachableHint"))], true); return; }
    if (outcome.kind === "error") {
      var title = outcome.status === 404 ? t("notFound") : outcome.status === 400 ? t("invalid") : outcome.status === 429 ? t("limited") : t("error");
      show([el("strong", title + " (HTTP " + outcome.status + ")"), el("p", outcome.message || t("unexpected").replace("{status}", outcome.status))], true);
      return;
    }
    var body = outcome.body;
    var rating = body.rating || {};
    var site = body.site || {};
    var pill = el("span", rating.value === "NOT_CHECKED" ? t("notChecked") : rating.value, "pill " + (rating.value || ""));
    pill.id = "rating-value";
    pill.setAttribute("data-value", rating.value || "");
    // The English meaning comes from the API; this page shows it in the chosen language.
    var meaning = el("p", lang === "en" ? rating.meaning : (TEXT.zh.meaning[rating.value] || rating.meaning));
    meaning.id = "rating-meaning";
    meaning.setAttribute("data-api-meaning", rating.meaning || "");
    var details = el("dl");
    [[t("site"), site.address + (site.name ? " · " + site.name : "")], [t("chain"), site.chainName],
     [t("findings"), body.findingCount], [t("wallet"), body.facts && fact(body.facts.usesWallet.status)],
     [t("onchain"), body.facts && fact(body.facts.fullyOnChain.status)], [t("check"), body.inspection && fact(body.inspection.status)],
     // Fields added after version 1 are optional: older servers omit them.
     [t("graph"), body.payloadGraph ? fact(body.payloadGraph.status) : t("graphNone")],
     [t("derived"), body.derivedContent ? body.derivedContent.unitCount : 0],
     [t("reviewed"), rating.reviewedByHand ? t("yes") : t("no")], [t("lastChecked"), body.lastChecked || t("never")]]
      .forEach(function (row) { details.appendChild(el("dt", row[0])); details.appendChild(el("dd", row[1])); });
    var nodes = [pill, meaning, details];
    // Findings in decompressed or embedded content: "file" is the original
    // verified file, derived.logicalPath the content inside it. Text only.
    var derived = (body.findings || []).filter(function (finding) { return finding.source === "derived" && finding.derived; });
    if (derived.length) {
      var list = el("ul");
      list.id = "derived-findings";
      derived.slice(0, DERIVED_SHOWN).forEach(function (finding) {
        var where = finding.derived.logicalPath + (finding.derived.line ? " (" + t("line") + " " + finding.derived.line + ")" : "");
        list.appendChild(el("li", finding.level + " " + finding.checkId + ": " + finding.file + " → " + t("inside") + " " + where));
      });
      nodes.push(el("p", t("derivedFindings") + " (" + derived.length + ")"), list);
    }
    show(nodes, false);
  }

  async function load() {
    var address = document.getElementById("address").value.trim();
    var api = document.getElementById("api").value.trim().replace(/\/+$/, "");
    var url = (api || "") + "/api/v1/sites/" + encodeURIComponent(address);
    source.textContent = t("request") + url;
    show([el("p", t("loading"))], false);
    var response;
    try {
      response = await fetch(url, { headers: { Accept: "application/json" } });
    } catch (error) {
      last = { kind: "unreachable" };
      render(last);
      return;
    }
    var body = null;
    try { body = await response.json(); } catch (error) { body = null; }
    if (!response.ok || !body || body.error) {
      last = { kind: "error", status: response.status, message: body && body.error ? body.error.message : null };
    } else {
      last = { kind: "ok", body: body };
    }
    render(last);
  }

  form.addEventListener("submit", function (event) { event.preventDefault(); load(); });
  applyLanguage();
  fetch("/lang/status", { headers: { Accept: "application/json" } })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (status) {
      if (!status || !Array.isArray(status.languages) || status.languages.indexOf("zh") === -1) return;
      langNav.hidden = false;
      if (/(?:^|;\s*)tv_lang=zh(?:;|$)/.test(document.cookie)) { lang = "zh"; applyLanguage(); }
    })
    .catch(function () { /* stays English */ });
  if (params.get("address")) load();
})();
