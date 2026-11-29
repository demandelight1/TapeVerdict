// Website text in English and Simplified Chinese.
//
// Each entry is [English, Chinese draft, optional context for the reviewer].
// The Chinese text is a DRAFT: it has not been reviewed by a native speaker.
// docs/translations/zh-review.md is generated from this file
// (npm run i18n:review-doc) for that review.
//
// Only website text lives here. The versioned JSON API stays in English with
// a stable schema, whatever language a visitor chooses.

import { CHECK_ENTRIES } from "./i18n-checks.js";

export const LANGS = Object.freeze(["en", "zh"]);
export const DEFAULT_LANG = "en";
export const LANG_COOKIE = "tv_lang";
export const HTML_LANG = Object.freeze({ en: "en", zh: "zh-Hans" });

const ENTRIES = {
  // ---------------------------------------------------------------- shared
  "meta.title": ["TapeVerdict: danger checks for TapeOut sites", "TapeVerdict：TapeOut 网站危险检查", "Browser tab title"],
  "meta.description": ["Look up any TapeOut site on X Layer and see whether its files show danger signs, with the evidence.", "查询 X Layer 上的任意 TapeOut 网站，查看其文件是否存在危险迹象及相关证据。", "Search engine description"],
  "nav.label": ["Main", "主导航", "Screen-reader label for the main navigation"],
  "nav.home": ["Home", "首页"],
  "nav.sites": ["Explore Sites", "浏览网站"],
  "nav.howWeCheck": ["How We Check", "检查方法"],
  "nav.badge": ["Get a Badge", "获取徽章"],
  "nav.developers": ["Developers", "开发者"],
  "nav.reportMistake": ["Report a Mistake", "报告错误"],
  "nav.skip": ["Skip to content", "跳到正文"],
  "nav.homeLabel": ["TapeVerdict home", "TapeVerdict 首页", "Screen-reader label for the logo link"],
  "lang.label": ["Language", "语言", "Screen-reader label for the language switch"],
  "footer.disclaimer": ["TapeVerdict reads the files of TapeOut sites and looks for known danger signs. A green result means no danger signs were found. It is not a guarantee.", "TapeVerdict 读取 TapeOut 网站的文件并查找已知的危险迹象。绿色结果表示未发现危险迹象，但这并不是保证。"],
  "footer.meta": ["Results come from stored scans. Viewing this website never starts a scan.", "结果来自已保存的扫描记录。浏览本网站不会触发任何扫描。"],
  "footer.label": ["Footer", "页脚"],
  "footer.sites": ["Explore Sites", "浏览网站"],
  "footer.howWeCheck": ["How We Check", "检查方法"],
  "footer.badge": ["Get a Badge", "获取徽章"],
  "footer.developers": ["Developer API", "开发者接口"],
  "footer.demo": ["API Demo", "接口演示"],
  "footer.reportMistake": ["Report a Mistake", "报告错误"],
  "loading": ["Loading results…", "正在加载结果…"],

  "search.label": ["Site address", "网站地址"],
  "search.placeholder": ["1.2.344.tape or 1-2-344.tapekit.org", "1.2.344.tape 或 1-2-344.tapekit.org", "Input placeholder; keep the example addresses"],
  "search.button": ["Check", "查询"],
  "search.hint.accepts": ["Accepts", "支持："],
  "search.hint.gateway": ["gateway links like", "网关链接，例如"],
  "search.hint.container": ["a container address", "容器地址"],
  "search.hint.name": ["or part of a site name.", "或网站名称的一部分。"],

  // ---------------------------------------------------------------- ratings
  "rating.label.GREEN": ["Green", "绿色"],
  "rating.label.YELLOW": ["Yellow", "黄色"],
  "rating.label.RED": ["Red", "红色"],
  "rating.label.GREY": ["Grey", "灰色"],
  "rating.label.NOT_CHECKED": ["Not checked", "未检查"],
  "rating.meaning.GREEN": ["No danger signs found.", "未发现危险迹象。", "Colour text from docs/03-DANGER-CHECKS.md"],
  "rating.meaning.YELLOW": ["Be careful.", "请小心。", "Colour text from docs/03-DANGER-CHECKS.md"],
  "rating.meaning.RED": ["Dangerous.", "危险。", "Colour text from docs/03-DANGER-CHECKS.md"],
  "rating.meaning.GREY": ["Could not check.", "无法检查。", "Colour text from docs/03-DANGER-CHECKS.md"],
  "rating.meaning.NOT_CHECKED": ["Not yet checked.", "尚未检查。"],
  "rating.detail.GREEN": ["Every supported file was checked by all nine danger checks and none of them matched. This is not a guarantee: the checks look for known danger signs only.", "所有支持的文件都已通过全部九项危险检查，且没有任何匹配。这并不是保证：这些检查只查找已知的危险迹象。"],
  "rating.detail.YELLOW": ["At least one caution sign was found. Read the findings before you connect a wallet.", "发现了至少一个警示迹象。连接钱包前请先阅读检查结果。"],
  "rating.detail.RED": ["At least one danger sign was found. Do not enter a recovery phrase or connect a wallet.", "发现了至少一个危险迹象。请勿输入助记词，也不要连接钱包。"],
  "rating.detail.GREY": ["TapeVerdict could not finish checking this site, so it has no green, yellow or red result. Treat it with care.", "TapeVerdict 未能完成对此网站的检查，因此没有绿色、黄色或红色结果。请谨慎对待。"],
  "rating.detail.NOT_CHECKED": ["This site was found on-chain but its files have not been checked yet. No rating exists.", "此网站已在链上被发现，但其文件尚未检查，因此还没有评级。"],
  "fact.YES": ["YES", "是"],
  "fact.NO": ["NO", "否"],
  "fact.UNKNOWN": ["UNKNOWN", "未知"],
  "chain.196": ["X Layer", "X Layer", "Network name; normally not translated"],
  "chain.56": ["BNB Smart Chain", "BNB Smart Chain", "Network name; normally not translated"],
  "chain.8453": ["Base", "Base", "Network name; normally not translated"],
  "chain.other": ["Chain {chain}", "链 {chain}"],

  // ---------------------------------------------------------------- landing
  "landing.eyebrow": ["Danger checks for TapeOut sites on X Layer", "X Layer 上 TapeOut 网站的危险检查"],
  "landing.title": ["Know what is behind a TapeOut site's rating.", "了解 TapeOut 网站评级背后的依据。"],
  "landing.lead": ["TapeVerdict inspects available TapeOut site files for known danger signs and shows the findings, evidence and inspection coverage behind each rating.", "TapeVerdict 检查 TapeOut 网站可获取的文件，查找已知的危险迹象，并展示每个评级背后的检查结果、证据和检查覆盖范围。"],
  "landing.cta.explore": ["Explore Site Reports", "浏览网站报告"],
  "landing.cta.how": ["How It Works", "工作原理"],
  "landing.results.title": ["Five possible results", "五种可能的结果"],
  "landing.results.sub": ["Each result is shown with its colour, a symbol and words, so it never depends on colour alone.", "每种结果都同时用颜色、符号和文字显示，不会只依赖颜色。"],
  "landing.state.GREEN": ["Every supported file was checked by all nine danger checks and none matched.", "所有支持的文件都已通过全部九项危险检查，且没有任何匹配。"],
  "landing.state.YELLOW": ["At least one caution sign was found, such as an unlimited token approval.", "发现了至少一个警示迹象，例如无限额度的代币授权。"],
  "landing.state.RED": ["At least one danger sign was found, such as a request for a recovery phrase.", "发现了至少一个危险迹象，例如要求输入助记词。"],
  "landing.state.GREY": ["Checking could not finish, for example because files were missing or too large.", "检查未能完成，例如文件缺失或过大。"],
  "landing.state.NOT_CHECKED.text": ["No inspection has been completed yet.", "尚未完成任何检查。"],
  "landing.state.NOT_CHECKED": ["The site was found on-chain but its files have not been checked.", "此网站已在链上被发现，但其文件尚未检查。"],
  "landing.results.note": ["A rating reflects the inspection results and the coverage available when the site was last checked. Green means no known danger signs were found in the files that could be checked. It is not a guarantee, and every report shows what was and was not inspected.", "评级反映的是最近一次检查时的检查结果和可覆盖的范围。绿色表示在可检查的文件中未发现已知的危险迹象。这不是保证，每份报告都会说明哪些内容已检查、哪些未检查。"],
  "landing.how.title": ["How it works", "工作原理"],
  "landing.how.sub": ["TapeVerdict reads the files a site stores on TapeOut. It does not run the site's code.", "TapeVerdict 读取网站存储在 TapeOut 上的文件，不会运行网站的代码。"],
  "landing.step1.title": ["Inspect", "检查"],
  "landing.step1.text": ["TapeVerdict checks available site files for known danger signs.", "TapeVerdict 检查网站可获取的文件，查找已知的危险迹象。"],
  "landing.step2.title": ["Review evidence", "查看证据"],
  "landing.step2.text": ["Findings include the relevant check, file and supporting evidence.", "每条检查结果都包含对应的检查项、文件和证据。"],
  "landing.step3.title": ["Understand the result", "理解结果"],
  "landing.step3.text": ["The report shows the rating together with incomplete or skipped inspection work.", "报告在显示评级的同时，也会列出未完成或被跳过的检查。"],
  "landing.how.note": ["The checks look for specific, known danger signs. They are not a complete security audit.", "这些检查只查找特定的已知危险迹象，并不是完整的安全审计。"],
  "landing.how.more": ["Read exactly what each check looks for", "查看每项检查的具体内容"],
  "landing.badge.title": ["Show your rating with a badge", "用徽章展示您的评级"],
  "landing.badge.text": ["Site owners can embed a small badge that shows their current TapeVerdict result and links to the full report. It updates when the result changes.", "网站所有者可以嵌入一个小徽章，显示当前的 TapeVerdict 结果并链接到完整报告。结果变化时徽章会随之更新。"],
  "landing.badge.example": ["Example of the badge design", "徽章样式示例"],
  "landing.badge.exampleAlt": ["Example of the badge design: TapeVerdict, No danger signs found", "徽章样式示例：TapeVerdict，未发现危险迹象"],

  // ---------------------------------------------------------------- sites dashboard
  "sites.meta": ["Explore sites", "浏览网站"],
  "sites.eyebrow": ["Danger checks for TapeOut sites", "TapeOut 网站危险检查"],
  "sites.title": ["Check a TapeOut site before you connect your wallet.", "连接钱包前，先检查 TapeOut 网站。"],
  "sites.intro": ["TapeOut proves a site's files were not changed. TapeVerdict reads those files and looks for danger signs, such as requests for your recovery phrase or unlimited token approvals.", "TapeOut 可以证明网站的文件没有被篡改。TapeVerdict 读取这些文件，查找危险迹象，例如索要助记词或请求无限额度的代币授权。"],
  "sites.results": ["Results", "结果"],
  "sites.resultsOn": ["Results on {chain}", "{chain} 上的结果"],
  "sites.known": ["{count} sites known", "已知 {count} 个网站"],
  "sites.knownOn": ["{count} sites known on {chain}", "{chain} 上已知 {count} 个网站"],
  "sites.totalsLabel": ["Sites by result", "按结果分类的网站"],
  "sites.totalsNote": ["Not checked sites were found on-chain but have no result yet. They are not counted in any colour.", "“未检查”的网站已在链上被发现，但还没有结果，不计入任何颜色。"],
  "sites.all": ["All sites", "全部网站"],
  "sites.showing": ["Showing {shown} of {total} sites", "显示 {shown} / {total} 个网站"],
  "sites.filter.label": ["Filter sites", "筛选网站"],
  "sites.filter.chain": ["Chain", "链"],
  "sites.filter.allChains": ["All chains", "全部链"],
  "sites.filter.result": ["Result", "结果"],
  "sites.filter.allResults": ["All results", "全部结果"],
  "sites.filter.text": ["Name or address contains", "名称或地址包含"],
  "sites.filter.apply": ["Apply", "应用"],
  "sites.filter.clear": ["Clear", "清除"],
  "sites.empty": ["No sites match these filters.", "没有符合这些筛选条件的网站。"],
  "sites.showAll": ["Show all sites", "显示全部网站"],
  "sites.unnamed": ["Unnamed site", "未命名网站"],
  "sites.notActive": ["Not active", "未激活"],
  "sites.checked": ["Checked {date}", "检查于 {date}"],
  "sites.neverChecked": ["Never checked", "从未检查"],

  // ---------------------------------------------------------------- lookup / not found
  "lookup.meta": ["Look up a site", "查询网站"],
  "lookup.title.empty": ["Look up a site", "查询网站"],
  "lookup.title.notFound": ["Site not found", "未找到网站"],
  "lookup.title.couldNot": ["We could not find that site", "找不到该网站"],
  "lookup.title.matches": ["{count} sites match “{query}”", "有 {count} 个网站与“{query}”匹配"],
  "lookup.noRecord": ["TapeVerdict has no record of {address} on {chain}.", "TapeVerdict 没有 {chain} 上 {address} 的记录。"],
  "lookup.mayNotExist": ["It may not exist, it may not have an open site, or it may have been created after the latest site discovery.", "该网站可能不存在、尚未开通，或者是在最近一次网站发现之后才创建的。"],
  "lookup.xlayerOnly": ["TapeVerdict currently lists X Layer sites only.", "TapeVerdict 目前只收录 X Layer 上的网站。"],
  "lookup.noContainer": ["No known site uses the container address {container}.", "没有已知网站使用容器地址 {container}。"],
  "lookup.youSearched": ["You searched for {query}.", "您搜索的是 {query}。"],
  "lookup.browse": ["Browse all sites", "浏览全部网站"],
  "query.empty": ["Type or paste a TapeOut site address.", "请输入或粘贴 TapeOut 网站地址。"],
  "query.too-long": ["That is too long to be a TapeOut site address.", "内容过长，不是有效的 TapeOut 网站地址。"],
  "query.invalid-number": ["That looks like a gateway address, but its numbers are not valid.", "这看起来像网关地址，但其中的数字无效。"],
  "query.invalid-address": ["That looks like a TapeOut address, but it is not valid.", "这看起来像 TapeOut 地址，但它无效。"],
  "query.not-an-address": ["That is not a TapeOut site address, and no site name matches it.", "这不是 TapeOut 网站地址，也没有匹配的网站名称。"],
  "query.unknown-network": ["That address is for a network TapeVerdict does not know.", "该地址属于 TapeVerdict 不支持的网络。"],
  "query.processor-contract": ["Addresses written as a processor contract with #ID cannot be looked up here. Use the site name instead, for example 1.2.344.tape.", "这里无法查询“处理器合约 + #ID”形式的地址。请改用网站名称，例如 1.2.344.tape。"],
  "notFound.title": ["Page not found", "页面不存在"],
  "notFound.text": ["That page does not exist. To check a site, enter its address below.", "该页面不存在。如需检查网站，请在下方输入地址。"],
  "error.title": ["Results are unavailable right now", "暂时无法获取结果"],
  "error.text": ["TapeVerdict could not read its stored results. Nothing about any site has changed. Please try again in a moment.", "TapeVerdict 无法读取已保存的结果。所有网站的信息均未改变。请稍后重试。"],
  "error.retry": ["Try again", "重试"],
  "error.home": ["Home", "首页"],

  // ---------------------------------------------------------------- site report
  "report.metaTitle": ["{address} report", "{address} 报告"],
  "report.metaFallback": ["Site report", "网站报告"],
  "report.back": ["← All sites", "← 全部网站"],
  "report.active": ["Active", "已激活"],
  "report.notActive": ["Not active", "未激活"],
  "report.unnamed": ["Unnamed site", "未命名网站"],
  "report.open": ["Open site", "打开网站"],
  "report.openSr": [" (opens {host} in a new tab)", "（在新标签页中打开 {host}）"],
  "report.openNote": ["Opens {host}. TapeVerdict does not load the site itself.", "将打开 {host}。TapeVerdict 本身不会加载该网站。"],
  "report.result": ["Result", "结果"],
  "report.reviewed.title": ["Reviewed by hand", "人工复核"],
  "report.reviewed.set": ["A reviewer set this result to {colour}.", "复核人员将此结果设为{colour}。"],
  "report.reviewed.auto": ["The automatic result was {colour}.", "自动检查的结果为{colour}。"],
  "report.reviewed.noNote": ["No reviewer note was recorded.", "没有记录复核说明。"],
  "report.reviewed.by": ["Reviewed by {reviewer} on {date}.", "复核人：{reviewer}，日期：{date}。"],
  "report.reviewed.on": ["Reviewed on {date}.", "复核日期：{date}。"],
  "report.reviewed.stillIncomplete": ["The hand review sets the result only. The automatic check below is still incomplete.", "人工复核只改变结果。下方的自动检查仍未完成。"],
  "report.reviewed.detail": ["A reviewer set this result by hand. The note below explains why; the automatic findings are listed under it.", "此结果由复核人员手动设定。原因见下方说明，自动检查的结果列在其后。"],
  "report.pastReview.title": ["Earlier hand review note", "此前的人工复核说明"],
  "report.pastReview.text": ["This note is kept for history. The hand review no longer changes the result.", "此说明仅作历史记录保留，该人工复核已不再影响结果。"],
  "report.findings": ["Findings", "检查结果"],
  "report.findings.notChecked": ["This site has not been checked yet, so there are no findings and no result. It will be checked in a future scan.", "此网站尚未检查，因此没有检查结果，也没有评级。它会在之后的扫描中被检查。"],
  "report.findings.noneComplete": ["No danger signs were found in the checked files.", "已检查的文件中未发现危险迹象。"],
  "report.findings.noneIncomplete": ["No danger signs were found in the files that could be checked. Checking was incomplete, so this is not a green result.", "在可检查的文件中未发现危险迹象。但检查未完成，因此这不是绿色结果。"],
  "report.findings.groupLabel": ["{checkId}: {count} findings", "{checkId}：{count} 条结果"],
  "report.level.RED": ["Danger", "危险"],
  "report.level.YELLOW": ["Caution", "警示"],
  "report.findings.mismatch": ["The stored report counted {stored} findings but {current} are current now. The site's files may have changed since it was last rated. It will be rechecked in the next scan.", "已保存的报告记录了 {stored} 条结果，但目前有效的为 {current} 条。网站文件可能在上次评级后发生了变化，将在下次扫描时重新检查。"],
  "report.findings.older": ["{count} older findings were found in earlier versions of the files and no longer count.", "有 {count} 条较早的结果来自文件的旧版本，已不再计入。"],
  "report.findings.older.one": ["1 older finding was found in an earlier version of the files and no longer counts.", "有 1 条较早的结果来自文件的旧版本，已不再计入。"],
  "report.facts": ["Facts", "基本信息"],
  "report.fact.wallet": ["Uses a wallet", "使用钱包"],
  "report.fact.onchain": ["Fully on-chain", "完全上链"],
  "report.fact.noGateway": ["No TapeOut gateway record is available, so TapeVerdict never reports YES without it.", "目前没有可用的 TapeOut 网关记录，因此 TapeVerdict 不会在缺少该记录时显示“是”。"],
  "report.fact.files": ["Files checked", "已检查文件"],
  "report.fact.filesChecked": ["{checked} of {total} files checked by all nine checks", "{total} 个文件中有 {checked} 个已通过全部九项检查"],
  "report.fact.filesChecked.one": ["{checked} of 1 file checked by all nine checks", "1 个文件中有 {checked} 个已通过全部九项检查"],
  "report.fact.mediaSkipped": ["{count} image or media files skipped", "跳过了 {count} 个图片或媒体文件"],
  "report.fact.mediaSkipped.one": ["1 image or media file skipped", "跳过了 1 个图片或媒体文件"],
  "report.fact.binarySkippedLegacy": ["{count} files skipped as binary by their declared type", "按声明的类型跳过了 {count} 个二进制文件", "Older reports: the skipped files' content was not identified"],
  "report.fact.binarySkippedLegacy.one": ["1 file skipped as binary by its declared type", "按声明的类型跳过了 1 个二进制文件"],
  "report.fact.otherBinarySkipped": ["{count} other binary files skipped (content identified as a known binary format)", "跳过了 {count} 个其他二进制文件（内容已识别为已知的二进制格式）"],
  "report.fact.otherBinarySkipped.one": ["1 other binary file skipped (content identified as a known binary format)", "跳过了 1 个其他二进制文件（内容已识别为已知的二进制格式）"],
  "report.fact.notInspectedExecutable": ["{count} WebAssembly files not inspected (no inspected code was found to use them)", "{count} 个 WebAssembly 文件未检查（未发现已检查的代码使用它们）"],
  "report.fact.notInspectedExecutable.one": ["1 WebAssembly file not inspected (no inspected code was found to use it)", "1 个 WebAssembly 文件未检查（未发现已检查的代码使用它）"],
  "report.fact.notInspectedArchive": ["{count} archives not inspected (no inspected code was found to extract them)", "{count} 个压缩包未检查（未发现已检查的代码解压它们）"],
  "report.fact.notInspectedArchive.one": ["1 archive not inspected (no inspected code was found to extract it)", "1 个压缩包未检查（未发现已检查的代码解压它）"],
  "report.fact.notInspectedCompressed": ["{count} compressed files not inspected (no inspected code was found to decompress them)", "{count} 个压缩文件未检查（未发现已检查的代码解压它们）"],
  "report.fact.notInspectedCompressed.one": ["1 compressed file not inspected (no inspected code was found to decompress it)", "1 个压缩文件未检查（未发现已检查的代码解压它）"],
  "report.fact.notCheckedFiles": ["{count} not checked", "{count} 个未检查"],
  "report.fact.checkedSize": ["Checked size: {size}", "已检查大小：{size}"],
  "report.fact.noFilesChecked": ["No files have been checked.", "尚未检查任何文件。"],
  "report.fact.size": ["Total size", "总大小"],
  "report.fact.sizeValue": ["{size} in {count} listed files", "共 {count} 个文件，{size}"],
  "report.fact.sizeValue.one": ["{size} in 1 listed file", "共 1 个文件，{size}"],
  "report.fact.notListed": ["Files have not been listed yet.", "尚未列出文件。"],
  "report.fact.noFiles": ["No files are recorded.", "没有文件记录。"],
  "report.fact.lastChanged": ["Last changed", "最近更改"],
  "report.fact.lastChecked": ["Last checked", "最近检查"],
  "report.fact.unknownDate": ["Unknown", "未知"],
  "report.fact.never": ["Never", "从未"],
  "report.evidence": ["Evidence ({count})", "证据（{count}）"],
  "report.more": ["and {count} more", "另有 {count} 条"],
  "report.inspection.title": ["How complete the check was", "检查完整度"],
  "report.inspection.complete": ["Complete. Every supported file was read, verified against TapeOut's fingerprint and checked by all nine danger checks.", "完整。所有支持的文件都已读取、通过 TapeOut 指纹验证，并经过全部九项危险检查。"],
  "report.inspection.incomplete": ["Incomplete. {count} problems stopped a full check, so the result cannot be green.", "不完整。有 {count} 个问题导致检查未能全部完成，因此结果不可能是绿色。"],
  "report.inspection.incomplete.one": ["Incomplete. 1 problem stopped a full check, so the result cannot be green.", "不完整。有 1 个问题导致检查未能全部完成，因此结果不可能是绿色。"],
  "report.inspection.hidden": ["and {count} more not shown.", "另有 {count} 条未显示。"],
  "report.reportMistake": ["Think this result is wrong? Report a mistake.", "认为结果有误？报告错误。"],
  "report.file.VERIFIED": ["Read and verified", "已读取并验证"],
  "report.file.SKIPPED_BINARY": ["Skipped: image or media file", "已跳过：图片或媒体文件"],
  "report.file.SKIPPED_UNSUPPORTED": ["Not inspected: unsupported file type", "未检查：不支持的文件类型"],
  "report.file.SKIPPED_TOO_LARGE": ["Not inspected: over the size limit", "未检查：超过大小限制"],
  "report.file.SKIPPED_INACTIVE": ["Not read: site not active", "未读取：网站未激活"],
  "report.file.INTEGRITY_FAILED": ["Failed TapeOut's integrity check", "未通过 TapeOut 完整性校验"],
  "report.file.PENDING": ["Not read yet", "尚未读取"],
  "report.file.other": ["Other ({status})", "其他（{status}）"],
  "report.file.NOT_CONTENT_CHECKED": ["Not inspected: no type information and content not yet identified", "未检查：没有类型信息，内容尚未识别"],
  "report.file.SKIPPED_BINARY_VERIFIED": ["Skipped: content identified as a known binary format", "已跳过：内容已识别为已知的二进制格式"],
  "report.file.SKIPPED_EXECUTABLE": ["Not inspected: WebAssembly, not used by inspected code", "未检查：WebAssembly，未被已检查的代码使用"],
  "report.file.SKIPPED_EXECUTABLE_USED": ["Not inspected: WebAssembly loaded by the site's code", "未检查：被网站代码加载的 WebAssembly"],
  "report.file.SKIPPED_ARCHIVE": ["Not inspected: archive, not extracted by inspected code", "未检查：压缩包，未被已检查的代码解压"],
  "report.file.SKIPPED_ARCHIVE_USED": ["Not inspected: archive extracted by the site's code", "未检查：被网站代码解压的压缩包"],
  "report.file.SKIPPED_COMPRESSED": ["Not inspected: compressed data, not decompressed by inspected code", "未检查：压缩数据，未被已检查的代码解压"],
  "report.file.SKIPPED_COMPRESSED_USED": ["Not inspected: compressed content the site's code decompresses and uses", "未检查：网站代码会解压并使用的压缩内容"],
  "report.file.SKIPPED_UNSUPPORTED_TEXT": ["Not inspected: text in a format the checks cannot read", "未检查：检查无法读取的文本格式"],
  "report.file.SKIPPED_AMBIGUOUS": ["Not inspected: content not recognised", "未检查：无法识别的内容"],
  "report.reason.GREEN": ["No danger signs found. Every supported file was checked by all nine danger checks.", "未发现危险迹象。所有支持的文件都已通过全部九项危险检查。"],
  "report.reason.YELLOW": ["Be careful. {yellow} YELLOW danger signs found.", "请小心。发现 {yellow} 个黄色警示迹象。"],
  "report.reason.RED": ["Dangerous. {red} RED danger signs found.", "危险。发现 {red} 个红色危险迹象。"],
  "report.reason.REDYELLOW": ["Dangerous. {red} RED and {yellow} YELLOW danger signs found.", "危险。发现 {red} 个红色危险迹象和 {yellow} 个黄色警示迹象。"],
  "report.reason.GREY": ["Could not check. Inspection was incomplete ({problems} problems).", "无法检查。检查未完成（{problems} 个问题）。"],
  "report.reason.GREYYELLOW": ["Could not check. Inspection was incomplete ({problems} problems). {yellow} YELLOW danger signs were still found and are listed.", "无法检查。检查未完成（{problems} 个问题）。仍发现 {yellow} 个黄色警示迹象，已在下方列出。"],
  "report.reason.incompleteSuffix": [" Inspection was incomplete ({problems} problems), so not every file was checked.", "检查未完成（{problems} 个问题），因此并非所有文件都已检查。"],
  "problem.SITE_INACTIVE": ["The site is not active, so its files could not be checked.", "网站未激活，因此无法检查其文件。"],
  "problem.INVENTORY_UNKNOWN": ["No completed file inventory has been recorded for this site.", "尚未记录此网站的完整文件清单。"],
  "problem.INVENTORY_EMPTY": ["The manifest returned no files, and an empty manifest cannot be confirmed as a genuinely empty site.", "文件清单为空，无法确认该网站确实没有文件。"],
  "problem.INVENTORY_OTHER": ["The latest file inventory was not complete ({status}).", "最新的文件清单不完整（{status}）。"],
  "problem.NO_FILES": ["No current files were found, so nothing could be checked.", "未找到当前文件，因此没有可检查的内容。"],
  "problem.CHECKS_UNAVAILABLE": ["Not all nine danger checks are available.", "九项危险检查并非全部可用。"],
  "problem.FILE_UNSUPPORTED": ["{path} has an unsupported or unrecognised file type and could not be inspected.", "{path} 的文件类型不受支持或无法识别，无法检查。"],
  "problem.FILE_TOO_LARGE": ["{path} exceeds the size limit and was not inspected.", "{path} 超过大小限制，未被检查。"],
  "problem.FILE_NOT_VERIFIED": ["{path} has no verified stored content.", "{path} 没有经过验证的存储内容。"],
  "problem.FILE_UNSUPPORTED_TEXT": ["{path} is readable text in a format the nine danger checks cannot inspect.", "{path} 是可读文本，但其格式无法由九项危险检查进行检查。"],
  "problem.FILE_AMBIGUOUS_CONTENT": ["{path} has content that is neither readable text nor a recognised file format, so it could not be inspected.", "{path} 的内容既不是可读文本，也不是可识别的文件格式，因此无法检查。"],
  "problem.FILE_COMPRESSED_USED": ["{path} is compressed content that the site's own code decompresses and uses; its contents could not be inspected.", "{path} 是网站自身代码会解压并使用的压缩内容，其中的内容无法检查。"],
  "problem.FILE_ARCHIVE_USED": ["{path} is an archive that the site's own code extracts; its contents could not be inspected.", "{path} 是网站自身代码会解压的压缩包，其中的内容无法检查。"],
  "problem.FILE_EXECUTABLE_USED": ["{path} is WebAssembly code that the site's own code loads; it could not be inspected.", "{path} 是网站自身代码会加载的 WebAssembly 代码，无法检查。"],
  "problem.STORED_CONTENT_INVALID": ["{path}: stored content could not be re-verified.", "{path}：存储的内容无法重新验证。"],
  "problem.CHECK_NOT_RUN": ["{checkId} has not completed for the current content of {path}.", "{checkId} 尚未对 {path} 的当前内容完成检查。"],
  "problem.CHECK_FAILED": ["{checkId} failed on {path}.", "{checkId} 在 {path} 上运行失败。"],
  "problem.CHECK_LIMIT_REACHED": ["{checkId} reached a work limit on {path}, so a sign may have been missed.", "{checkId} 在 {path} 上达到工作量上限，可能漏掉了迹象。"],
  "note.Inspection was incomplete, so wallet use could not be ruled out": ["Inspection was incomplete, so wallet use could not be ruled out", "检查未完成，因此无法排除使用钱包的可能。", "Stored fact note (generated by the rating engine)"],
  "note.Inspection was incomplete, so outside references could not be ruled out": ["Inspection was incomplete, so outside references could not be ruled out", "检查未完成，因此无法排除外部引用。", "Stored fact note"],
  "note.Some external URLs could not be classified statically": ["Some external URLs could not be classified statically", "部分外部网址无法通过静态分析归类。", "Stored fact note"],
  "note.Reads the blockchain only through the configured public nodes": ["Reads the blockchain only through the configured public nodes", "仅通过配置的公共节点读取区块链。", "Stored fact note"],
  "note.The stored files reference something outside": ["The stored files reference something outside", "存储的文件引用了外部资源。", "Stored fact note"],
  "note.The TapeOut gateway blocked an outside request while the site ran": ["The TapeOut gateway blocked an outside request while the site ran", "网站运行时，TapeOut 网关拦截了外部请求。", "Stored fact note"],
  "note.The stored files reference nothing outside, but no TapeOut gateway record of blocked requests is available, so the runtime condition could not be verified": ["The stored files reference nothing outside, but no TapeOut gateway record of blocked requests is available, so the runtime condition could not be verified", "存储的文件未引用任何外部资源，但没有可用的 TapeOut 网关拦截记录，因此无法核实运行时的情况。", "Stored fact note"],
  "note.The stored files reference nothing outside, but the TapeOut gateway record is incomplete, so the runtime condition could not be verified": ["The stored files reference nothing outside, but the TapeOut gateway record is incomplete, so the runtime condition could not be verified", "存储的文件未引用任何外部资源，但 TapeOut 网关记录不完整，因此无法核实运行时的情况。", "Stored fact note"],
  "note.The stored files reference nothing outside and the TapeOut gateway confirmed no outside request was blocked": ["The stored files reference nothing outside and the TapeOut gateway confirmed no outside request was blocked", "存储的文件未引用任何外部资源，且 TapeOut 网关确认没有拦截任何外部请求。", "Stored fact note"],
  "note.This site has not been checked yet.": ["This site has not been checked yet.", "此网站尚未检查。"],
  "note.No stored evidence.": ["No stored evidence.", "没有已保存的证据。"],
  "note.Stored data said yes without supporting evidence, so this is shown as unknown.": ["Stored data said yes without supporting evidence, so this is shown as unknown.", "已保存的数据显示为“是”，但缺少证据支持，因此显示为未知。"],
  "unknownSite.title": ["We could not find that site", "找不到该网站"],

  // ---------------------------------------------------------------- badge page
  "badge.meta": ["Badge for site owners", "网站所有者徽章"],
  "badge.title": ["Show your TapeVerdict badge", "展示您的 TapeVerdict 徽章"],
  "badge.intro": ["Add a small badge to your site or README. It shows your site's current TapeVerdict result and links to the full report. It updates by itself when the result changes.", "在您的网站或 README 中加入一个小徽章。它显示网站当前的 TapeVerdict 结果并链接到完整报告，结果变化时会自动更新。"],
  "badge.warn.title": ["Before you add it to a TapeOut site:", "在 TapeOut 网站上使用前请注意："],
  "badge.warn.loads": ["the badge image loads from TapeVerdict's server, outside TapeOut.", "徽章图片从 TapeVerdict 的服务器加载，位于 TapeOut 之外。"],
  "badge.warn.text": ["That is an outside connection, so your site would no longer count as fully on-chain, and the TapeOut gateway may block or report the request. If staying fully on-chain matters to you, link to your report with plain text instead, or show the badge only in places outside TapeOut, such as a README.", "这属于外部连接，因此您的网站将不再算作完全上链，TapeOut 网关也可能拦截或记录该请求。如果保持完全上链对您很重要，请改用纯文本链接到报告，或只在 TapeOut 之外的地方（例如 README）展示徽章。"],
  "badge.form.label": ["Your site address", "您的网站地址"],
  "badge.form.button": ["Get badge", "获取徽章"],
  "badge.yours": ["Your badge", "您的徽章"],
  "badge.alt": ["TapeVerdict result for {address}: {meaning}", "{address} 的 TapeVerdict 结果：{meaning}"],
  "badge.report": ["Report:", "报告："],
  "badge.snippet": ["HTML snippet", "HTML 代码"],
  "badge.copy": ["Copy snippet", "复制代码"],
  "badge.copied": ["Copied.", "已复制。"],
  "badge.copyFallback": ["Press Ctrl+C (or ⌘+C) to copy the selected text.", "请按 Ctrl+C（或 ⌘+C）复制选中的文字。"],
  "badge.noPublicUrl": ["This snippet uses the address you are viewing this page from ({base}), because no public address is configured for this TapeVerdict server (TAPEVERDICT_PUBLIC_URL).", "由于此 TapeVerdict 服务器没有配置公开地址（TAPEVERDICT_PUBLIC_URL），代码中使用的是您当前访问本页面的地址（{base}）。"],
  "badge.imageOnly": ["Image link only:", "仅图片链接："],
  "badge.unknown": ["TapeVerdict has no record of {address}. If you opened it recently, it may appear after the next site discovery.", "TapeVerdict 没有 {address} 的记录。如果您是最近开通的，它可能会在下次网站发现后出现。"],
  "badge.several": ["Several sites match “{query}”. Enter the site address instead, for example 1.2.344.tape.", "有多个网站与“{query}”匹配。请改为输入网站地址，例如 1.2.344.tape。"],
  "badge.noContainer": ["No known site uses that container address.", "没有已知网站使用该容器地址。"],
  "badge.developers": ["Building an app? Read about the public links.", "正在开发应用？请阅读公开接口说明。"],
  "badge.snippetAlt": ["TapeVerdict result for {address}", "TapeVerdict result for {address}", "Alt text inside the copied HTML snippet; kept in English because it is pasted onto other sites"],

  // ---------------------------------------------------------------- how we check
  "how.meta": ["How we check", "检查方法"],
  "how.title": ["How TapeVerdict checks a site", "TapeVerdict 如何检查网站"],
  "how.intro": ["TapeVerdict reads the text of a site's files as they are stored on TapeOut: HTML, JavaScript, CSS, JSON and SVG. Images and other media are skipped. Each file is verified against TapeOut's fingerprint, then nine checks look for known danger signs. Every finding names the file where it was found and keeps a short piece of evidence, so a person can confirm it.", "TapeVerdict 读取网站存储在 TapeOut 上的文件文本：HTML、JavaScript、CSS、JSON 和 SVG。图片和其他媒体文件会被跳过。每个文件都会先通过 TapeOut 指纹验证，然后由九项检查查找已知的危险迹象。每条检查结果都会注明发现位置所在的文件，并保留一小段证据，方便人工核实。"],
  "how.levels.title": ["Two levels of sign", "两种迹象级别"],
  "how.levels.red": ["RED: a danger sign. Honest sites almost never do this.", "红色：危险迹象。正规网站几乎不会这样做。"],
  "how.levels.yellow": ["YELLOW: a caution sign. Many honest sites do this too, so read the finding before deciding.", "黄色：警示迹象。许多正规网站也会这样做，请先阅读检查结果再做判断。"],
  "how.levels.rule": ["Any RED sign gives a RED result. Otherwise any YELLOW sign gives YELLOW. If every supported file was checked and nothing was found, the result is GREEN. If checking could not finish, the result is GREY. When a clue is weak or unclear, no sign is raised; when unsure between RED and YELLOW, TapeVerdict chooses YELLOW.", "只要有一个红色迹象，结果就是红色；否则只要有一个黄色迹象，结果就是黄色。如果所有支持的文件都已检查且没有发现任何迹象，结果为绿色。如果检查未能完成，结果为灰色。线索微弱或不明确时不会标记迹象；在红色和黄色之间无法确定时，TapeVerdict 选择黄色。"],
  "how.checks.red": ["Danger checks (RED)", "危险检查（红色）"],
  "how.checks.yellow": ["Caution checks (YELLOW)", "警示检查（黄色）"],
  "how.check.detects": ["What it detects", "检测内容"],
  "how.check.matters": ["Why it matters", "为何重要"],
  "how.check.honest": ["Why an honest site might trigger it", "正规网站为何也可能触发"],
  "how.check.notCounted": ["Not counted", "不计入"],
  "how.check.shown": ["Sentence shown on reports", "报告中显示的句子"],
  "how.not.title": ["What TapeVerdict does not check", "TapeVerdict 不检查的内容"],
  "how.not.contracts": ["Smart contracts. TapeVerdict does not audit the smart contracts a site talks to, or any other contract.", "智能合约。TapeVerdict 不审计网站所调用的智能合约，也不审计任何其他合约。"],
  "how.not.run": ["Live behaviour. TapeVerdict never runs a site's code or opens it in a browser, so it cannot see what the site does at run time, such as requests it makes only after loading or code it downloads later.", "实际运行行为。TapeVerdict 从不运行网站代码，也不会在浏览器中打开网站，因此无法看到网站运行时的行为，例如加载后才发出的请求或之后下载的代码。"],
  "how.not.media": ["Images and media. Only HTML, JavaScript, CSS, JSON and SVG files are read. Other files are listed but not inspected.", "图片和媒体。只读取 HTML、JavaScript、CSS、JSON 和 SVG 文件，其他文件只列出而不检查。"],
  "how.not.unknown": ["Unknown kinds of attack. The checks look for the nine known signs above. A new or well-hidden trick may not match any of them.", "未知类型的攻击。这些检查只查找上面列出的九种已知迹象，新的或隐藏得很好的手法可能不会被发现。"],
  "how.not.wallet": ["Your wallet or accounts. TapeVerdict has no wallet connection, payments or user accounts, and it never asks you to sign anything.", "您的钱包或账户。TapeVerdict 不连接钱包、不涉及支付、没有用户账户，也从不要求您签名。"],
  "how.not.guarantee": ["No guarantee. A green result means no known danger signs were found in the files that could be checked. It does not mean a site is guaranteed to be harmless.", "不作保证。绿色结果表示在可检查的文件中未发现已知的危险迹象，并不代表该网站一定无害。"],
  "how.hand.title": ["Hand review and mistakes", "人工复核与错误报告"],
  "how.hand.text": ["A person can review a site and set its result by hand, with a note. The report then says “Reviewed by hand” and shows the note. A hand review only applies to the files that were reviewed: when the site's files change, the review is cleared and the site is checked again.", "工作人员可以复核网站并手动设定结果，同时附上说明。报告中会显示“人工复核”及其说明。人工复核只适用于复核时的文件：网站文件发生变化后，该复核会被清除，网站会被重新检查。"],
  "how.hand.report": ["If you think a result is wrong, report a mistake.", "如果您认为某个结果有误，请报告错误。"],

  // ---------------------------------------------------------------- report a mistake
  "mistake.meta": ["Report a mistake", "报告错误"],
  "mistake.title": ["Report a mistake", "报告错误"],
  "mistake.intro": ["If you think a TapeVerdict result is wrong, tell us. Each report is read by a person, who may review the site by hand.", "如果您认为 TapeVerdict 的结果有误，请告诉我们。每份报告都会由工作人员阅读，并可能对网站进行人工复核。"],
  "mistake.privacy": ["We store only what you type here, with the date. We do not store your IP address. Contact details are optional: leave them empty if you do not want a reply.", "我们只保存您在此填写的内容和提交日期，不保存您的 IP 地址。联系方式为选填：如果不需要回复，请留空。"],
  "mistake.site": ["TapeOut site address", "TapeOut 网站地址"],
  "mistake.message": ["What is wrong?", "哪里有误？"],
  "mistake.messageHint": ["Describe the mistake ({min}–{max} characters). Please do not include private keys or recovery phrases.", "请描述错误（{min}–{max} 个字符）。请勿填写私钥或助记词。"],
  "mistake.contact": ["Contact (optional)", "联系方式（选填）"],
  "mistake.contactHint": ["For example an email address or handle, if you would like a reply. Up to {max} characters.", "如需回复，可填写电子邮箱或用户名等，最多 {max} 个字符。"],
  "mistake.submit": ["Send report", "提交报告"],
  "mistake.sending": ["Sending…", "正在提交…"],
  "mistake.sent.title": ["Thank you. Your report was received.", "谢谢，您的报告已收到。"],
  "mistake.sent.text": ["A person will read it. The site's report page will say “Reviewed by hand” if its result is changed.", "工作人员会阅读这份报告。如果网站结果被修改，其报告页面会显示“人工复核”。"],
  "mistake.another": ["Report another mistake", "报告其他错误"],
  "mistake.error.title": ["The report was not sent", "报告未能提交"],
  "mistake.error.site_required": ["Enter the site address.", "请输入网站地址。"],
  "mistake.error.site_invalid": ["That is not a valid TapeOut site address. Use a name such as 1.2.344.tape.", "这不是有效的 TapeOut 网站地址。请使用 1.2.344.tape 这样的名称。"],
  "mistake.error.site_unknown": ["TapeVerdict has no record of that site.", "TapeVerdict 没有该网站的记录。"],
  "mistake.error.message_short": ["Please describe the mistake in at least {min} characters.", "请至少用 {min} 个字符描述错误。"],
  "mistake.error.message_long": ["Please keep the description under {max} characters.", "描述请不要超过 {max} 个字符。"],
  "mistake.error.contact_long": ["Please keep the contact under {max} characters.", "联系方式请不要超过 {max} 个字符。"],
  "mistake.error.too_large": ["The report is too large.", "报告内容过大。"],
  "mistake.error.bad_request": ["The report could not be read. Please use the form on this page.", "无法读取报告，请使用本页面的表单提交。"],
  "mistake.error.rate_limited": ["Too many reports from your connection. Please wait {minutes} minutes and try again.", "您的网络提交的报告过多，请等待 {minutes} 分钟后再试。"],
  "mistake.error.unavailable": ["Reports cannot be saved right now. Please try again later.", "暂时无法保存报告，请稍后再试。"],
  "mistake.fromReport": ["Report a mistake about this site", "报告此网站的错误"],

  // ---------------------------------------------------------------- developers
  "dev.meta": ["Public links for app builders", "面向应用开发者的公开接口"],
  "dev.title": ["Public links for app builders", "面向应用开发者的公开接口"],
  "dev.intro": ["Three read-only links let other TapeOut apps show TapeVerdict results. They need no key. Nothing can be changed through them. Paths are relative to this TapeVerdict server.", "三个只读接口可让其他 TapeOut 应用展示 TapeVerdict 的结果。无需密钥，也无法通过它们修改任何内容。路径相对于本 TapeVerdict 服务器。"],
  "dev.links.title": ["The three links", "三个接口"],
  "dev.col.link": ["Link", "接口"],
  "dev.col.returns": ["Returns", "返回内容"],
  "dev.links.list": ["Every known site with its current result, page by page (JSON).", "所有已知网站及其当前结果，分页返回（JSON）。"],
  "dev.links.report": ["One site's full report: result, findings, facts and how complete the check was (JSON).", "单个网站的完整报告：结果、检查结果、基本信息和检查完整度（JSON）。"],
  "dev.links.badge": ["A small SVG badge showing the site's current result.", "显示网站当前结果的小型 SVG 徽章。"],
  "dev.links.address": ["{address} is a site name such as 1.2.344.tape. Other forms (1.2.344, gateway hosts such as 1-2-344.tapekit.org) are accepted; responses always use the canonical name. Encode # as %23.", "{address} 是网站名称，例如 1.2.344.tape。也接受其他形式（1.2.344、网关主机名如 1-2-344.tapekit.org），返回结果始终使用标准名称。# 需编码为 %23。"],
  "dev.results.title": ["What the results mean", "结果的含义"],
  "dev.col.rating": ["rating", "rating", "Field name; keep"],
  "dev.col.meaning": ["Meaning", "含义"],
  "dev.notChecked": ["Not yet checked. The site was found on-chain but has no result. checked is false.", "尚未检查。此网站已在链上被发现，但还没有结果。checked 为 false。"],
  "dev.rule.green": ["GREEN is not a guarantee. It means every supported file was checked and no known danger sign was found. Show it as “No danger signs found”.", "GREEN 不是保证。它表示所有支持的文件都已检查，且未发现已知的危险迹象。请显示为“未发现危险迹象”。"],
  "dev.rule.grey": ["GREY means checking could not finish (the site is not active, files are missing, too large or failed TapeOut's integrity check). Treat it as unknown, never as green.", "GREY 表示检查未能完成（网站未激活，或文件缺失、过大、未通过 TapeOut 完整性校验）。请视为未知，切勿视为绿色。"],
  "dev.rule.notChecked": ["NOT_CHECKED sites must not be counted in any colour. Use checked or rating.", "NOT_CHECKED 的网站不能计入任何颜色。请使用 checked 或 rating 字段判断。"],
  "dev.rule.files": ["facts.files.mediaSkipped counts files declared as images, audio, video or fonts. Files declared as application/octet-stream carry no type information: their verified content decides. otherBinarySkipped counts those identified as a known binary format; notInspected counts WebAssembly, archives and compressed files that no inspected code was found to use. Readable text the checks cannot inspect, unrecognised content, and payloads the site's code does use are not inspected and make the inspection incomplete. Older reports give null for the breakdown.", "facts.files.mediaSkipped 统计声明为图片、音频、视频或字体的文件。声明为 application/octet-stream 的文件没有类型信息，由经过验证的内容决定：otherBinarySkipped 统计被识别为已知二进制格式的文件；notInspected 统计未发现已检查代码使用的 WebAssembly、压缩包和压缩文件。检查无法读取的文本、无法识别的内容，以及网站代码确实会使用的载荷，都不会被检查，并会使检查不完整。较早的报告中这些细分字段为 null。"],
  "dev.rule.facts": ["Facts (usesWallet, fullyOnChain) are YES, NO or UNKNOWN. UNKNOWN means it could not be established; do not show it as NO. fullyOnChain is only ever YES with TapeOut gateway evidence, which is not available today.", "基本信息（usesWallet、fullyOnChain）的值为 YES、NO 或 UNKNOWN。UNKNOWN 表示无法确定，切勿显示为 NO。只有在具备 TapeOut 网关证据时 fullyOnChain 才会是 YES，而目前还没有这类证据。"],
  "dev.rule.inspection": ["inspection.status is COMPLETE, INCOMPLETE (with the problems listed) or NOT_CHECKED.", "inspection.status 的值为 COMPLETE、INCOMPLETE（并列出问题）或 NOT_CHECKED。"],
  "dev.rule.override": ["rating.reviewedByHand is true when a reviewer set the result; rating.override then holds the colour and note, and rating.automatic the automatic result.", "当复核人员设定了结果时，rating.reviewedByHand 为 true；此时 rating.override 包含颜色和说明，rating.automatic 为自动检查的结果。"],
  "dev.list.title": ["Site list", "网站列表"],
  "dev.list.perPage": ["perPage: 1 to 200, default 50. page starts at 1. Use totalPages to know when to stop.", "perPage：1 到 200，默认 50。page 从 1 开始。请根据 totalPages 判断何时停止。"],
  "dev.list.filters": ["Optional filters: rating (GREEN, YELLOW, RED, GREY, NOT_CHECKED) and chain (for example 196).", "可选筛选：rating（GREEN、YELLOW、RED、GREY、NOT_CHECKED）和 chain（例如 196）。"],
  "dev.list.total": ["total counts sites matching the filters; counts covers all known sites.", "total 为符合筛选条件的网站数量；counts 涵盖所有已知网站。"],
  "dev.list.order": ["The order is stable (by chain, then in the order sites were found). Unknown parameter values return 400.", "排序是固定的（先按链，再按网站被发现的顺序）。未知的参数值会返回 400。"],
  "dev.report.title": ["One site's report", "单个网站报告"],
  "dev.report.errors": ["Unknown sites return 404 and invalid addresses return 400, both with the same error shape:", "未知网站返回 404，无效地址返回 400，两者使用相同的错误格式："],
  "dev.report.untrusted": ["Names, file paths and evidence come from the sites themselves. Treat them as untrusted text and never insert them as HTML.", "名称、文件路径和证据来自网站本身。请将其视为不可信文本，切勿作为 HTML 插入页面。"],
  "dev.badge.title": ["Badge", "徽章"],
  "dev.badge.text": ["GET /api/v1/badge/1.2.344.tape.svg returns image/svg+xml. Unknown sites return a 404 “Unknown site” badge.", "GET /api/v1/badge/1.2.344.tape.svg 返回 image/svg+xml。未知网站返回 404 的“Unknown site”徽章。"],
  "dev.badge.owners": ["Site owners can copy a ready snippet from the badge page.", "网站所有者可以在徽章页面复制现成的代码。"],
  "dev.limits.title": ["Request limits", "请求限制"],
  "dev.limits.text": ["Each caller may make {perClient} requests per {window} seconds across the three links, and the server accepts at most {global} public requests per {window} seconds in total. Over the limit, the answer is 429 with Retry-After (seconds). Every response carries RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset.", "每个调用方在 {window} 秒内对三个接口合计最多可请求 {perClient} 次，服务器每 {window} 秒总共最多接受 {global} 次公开请求。超出限制时返回 429，并附带 Retry-After（秒）。每个响应都包含 RateLimit-Limit、RateLimit-Remaining 和 RateLimit-Reset。"],
  "dev.limits.badge": ["The badge returns a “Try again later” SVG with status 429.", "徽章在状态 429 时返回“Try again later”的 SVG。"],
  "dev.updates.title": ["How often results change", "结果多久更新一次"],
  "dev.updates.scans": ["Results change only when TapeVerdict scans again. Scans are designed to run every 6 hours; use lastChecked to see how recent a result is.", "只有 TapeVerdict 再次扫描时结果才会改变。扫描设计为每 6 小时运行一次；可通过 lastChecked 查看结果的时效。"],
  "dev.updates.cache": ["Responses may be cached: JSON for up to {json} seconds and badges for up to {badge} minutes. Polling more often than every few minutes gains nothing.", "响应可能被缓存：JSON 最多 {json} 秒，徽章最多 {badge} 分钟。比每几分钟更频繁地轮询没有意义。"],
  "dev.updates.cors": ["All links allow cross-origin requests (Access-Control-Allow-Origin: *), so a web page can call them directly.", "所有接口都允许跨域请求（Access-Control-Allow-Origin: *），网页可以直接调用。"],
  "dev.updates.stable": ["Version 1 fields will not be renamed or removed. New fields may be added; ignore fields you do not know.", "版本 1 的字段不会被重命名或删除。可能会新增字段，请忽略不认识的字段。"],
  "dev.updates.english": ["Responses are always in English, whatever language this website is shown in.", "无论本网站以何种语言显示，接口响应始终为英文。"],
  "dev.demo": ["See a test page that uses only the public link", "查看仅使用公开接口的测试页面"],
  ...CHECK_ENTRIES,
};

export const MESSAGES = Object.freeze({
  en: Object.freeze(Object.fromEntries(Object.entries(ENTRIES).map(([key, [en]]) => [key, en]))),
  zh: Object.freeze(Object.fromEntries(Object.entries(ENTRIES).map(([key, [, zh]]) => [key, zh]))),
});
export const CONTEXT = Object.freeze(Object.fromEntries(Object.entries(ENTRIES).filter(([, entry]) => entry[2]).map(([key, entry]) => [key, entry[2]])));

/**
 * Chinese release gate. The Chinese text is a draft until a native speaker has
 * reviewed it (docs/translations/zh-review.md), so it is offered only when the
 * server is started with TAPEVERDICT_ENABLE_ZH=1. Otherwise every page is
 * English and requests for Chinese are answered in English.
 */
export function zhEnabled(env = process.env) {
  return env.TAPEVERDICT_ENABLE_ZH === "1";
}

export function availableLangs(env = process.env) {
  return zhEnabled(env) ? [...LANGS] : [DEFAULT_LANG];
}

export function normalizeLang(value) {
  return LANGS.includes(value) ? value : DEFAULT_LANG;
}

/** Returns t(key, vars): looks up the text and fills {placeholders}. */
export function translator(lang) {
  const table = MESSAGES[normalizeLang(lang)];
  const t = (key, vars = {}) => {
    const text = table[key] ?? MESSAGES.en[key];
    if (text === undefined) throw new Error(`Missing text: ${key}`);
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
  };
  t.has = (key) => key in MESSAGES.en;
  // Singular form when one exists: t.n("key", 1, vars) uses "key.one".
  t.n = (key, count, vars = {}) => t(Number(count) === 1 && `${key}.one` in MESSAGES.en ? `${key}.one` : key, vars);
  t.lang = normalizeLang(lang);
  return t;
}

const DATE_FORMATS = {
  en: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }),
  zh: new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false }),
};

/** A date in UTC in the visitor's language, or null. */
export function formatDateIn(lang, value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${DATE_FORMATS[normalizeLang(lang)].format(date)} UTC`;
}

/** A redirect target after switching language: same-site paths only. */
export function safeNextPath(value) {
  const text = String(value ?? "");
  if (!text.startsWith("/") || text.startsWith("//") || text.startsWith("/\\") || /[\u0000-\u001F]/.test(text) || text.length > 1000) return "/";
  return text;
}
