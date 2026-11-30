# Chinese translation review

Status: NOT YET REVIEWED by a native speaker. Every Chinese text below is a draft.

Phase 8 is not fully accepted until a qualified native speaker of Simplified Chinese has reviewed this document.

## How to review

- Each row gives the English text, the Chinese draft and, where useful, context.
- Mark each row in the Review column as OK, or write the corrected Chinese.
- Keep `{placeholders}` (for example `{count}`, `{address}`) exactly as they are. They are filled in by the website.
- Site names, addresses, file paths and evidence are shown as stored and are not translated.
- The public JSON API (`/api/v1/...`) and the badge image stay in English by design.
- Tone: plain, calm and precise. The product must never claim that a site is safe. Green means "no danger signs found", not a guarantee.
- When the review is done, record the reviewer's name and the date here and update `docs/06-PROGRESS-CHECKLIST.md`.

Reviewer: ______________________    Date: ______________

Source: `lib/web/i18n.js` and `lib/web/i18n-checks.js`. Regenerate with `npm run i18n:review-doc` after any change.

## Report sentences for the nine checks

These come from `docs/03-DANGER-CHECKS.md` (marked there as drafts) and appear on every report that has findings.

| Check | Level | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| R1 | RED | This site asks for your secret recovery phrase or private key. No honest site needs this. | 此网站要求输入助记词或私钥。任何正规网站都不会这样做。 | |
| R2 | RED | This site hides its code on purpose, and that hidden code uses your wallet. | 此网站含有刻意混淆的代码，并且会调用钱包。 | |
| R3 | RED | This site changes what you copy or paste. It may swap a wallet address for another one. | 此网站会修改你复制或粘贴的内容，可能替换钱包地址。 | |
| Y1 | YELLOW | This site can ask for permission to spend unlimited tokens or all of your NFTs. | 此网站会请求无限额度的代币授权或全部 NFT 的授权。 | |
| Y2 | YELLOW | This site can ask your wallet to sign data you cannot read. | 此网站会请求钱包签署无法读懂的原始数据。 | |
| Y3 | YELLOW | This site connects to servers outside TapeOut. | 此网站会连接 TapeOut 之外的服务器。 | |
| Y4 | YELLOW | This site opens a live connection to an outside server. The TapeOut gateway cannot block this kind of connection. | 此网站会与外部服务器建立实时连接，网关无法拦截这类连接。 | |
| Y5 | YELLOW | This site hides some of its code on purpose. | 此网站含有刻意混淆的代码。 | |
| Y6 | YELLOW | This site uses hidden frames or sends you to another page without asking. | 此网站含有隐藏框架或强制跳转。 | |

## Page titles

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `meta.title` | Browser tab title | TapeVerdict: danger checks for TapeOut sites | TapeVerdict：TapeOut 网站危险检查 | |
| `meta.description` | Search engine description | Look up any TapeOut site on X Layer and see whether its files show danger signs, with the evidence. | 查询 X Layer 上的任意 TapeOut 网站，查看其文件是否存在危险迹象及相关证据。 | |

## Navigation

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `nav.label` | Screen-reader label for the main navigation | Main | 主导航 | |
| `nav.home` |  | Home | 首页 | |
| `nav.sites` |  | Explore Sites | 浏览网站 | |
| `nav.howWeCheck` |  | How We Check | 检查方法 | |
| `nav.badge` |  | Get a Badge | 获取徽章 | |
| `nav.developers` |  | Developers | 开发者 | |
| `nav.reportMistake` |  | Report a Mistake | 报告错误 | |
| `nav.skip` |  | Skip to content | 跳到正文 | |
| `nav.homeLabel` | Screen-reader label for the logo link | TapeVerdict home | TapeVerdict 首页 | |

## Language switch

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `lang.label` | Screen-reader label for the language switch | Language | 语言 | |

## Footer

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `footer.disclaimer` |  | TapeVerdict reads the files of TapeOut sites and looks for known danger signs. A green result means no danger signs were found. It is not a guarantee. | TapeVerdict 读取 TapeOut 网站的文件并查找已知的危险迹象。绿色结果表示未发现危险迹象，但这并不是保证。 | |
| `footer.meta` |  | Results come from stored scans. Viewing this website never starts a scan. | 结果来自已保存的扫描记录。浏览本网站不会触发任何扫描。 | |
| `footer.label` |  | Footer | 页脚 | |
| `footer.sites` |  | Explore Sites | 浏览网站 | |
| `footer.howWeCheck` |  | How We Check | 检查方法 | |
| `footer.badge` |  | Get a Badge | 获取徽章 | |
| `footer.developers` |  | Developer API | 开发者接口 | |
| `footer.demo` |  | API Demo | 接口演示 | |
| `footer.reportMistake` |  | Report a Mistake | 报告错误 | |

## Loading state

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `loading` |  | Loading results… | 正在加载结果… | |

## Search box

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `search.label` |  | Site address | 网站地址 | |
| `search.placeholder` | Input placeholder; keep the example addresses | 1.2.344.tape or 1-2-344.tapekit.org | 1.2.344.tape 或 1-2-344.tapekit.org | |
| `search.button` |  | Check | 查询 | |
| `search.hint.accepts` |  | Accepts | 支持： | |
| `search.hint.gateway` |  | gateway links like | 网关链接，例如 | |
| `search.hint.container` |  | a container address | 容器地址 | |
| `search.hint.name` |  | or part of a site name. | 或网站名称的一部分。 | |

## Ratings (colours and meanings)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `rating.label.GREEN` |  | Green | 绿色 | |
| `rating.label.YELLOW` |  | Yellow | 黄色 | |
| `rating.label.RED` |  | Red | 红色 | |
| `rating.label.GREY` |  | Grey | 灰色 | |
| `rating.label.NOT_CHECKED` |  | Not checked | 未检查 | |
| `rating.meaning.GREEN` | Colour text from docs/03-DANGER-CHECKS.md | No danger signs found. | 未发现危险迹象。 | |
| `rating.meaning.YELLOW` | Colour text from docs/03-DANGER-CHECKS.md | Be careful. | 请小心。 | |
| `rating.meaning.RED` | Colour text from docs/03-DANGER-CHECKS.md | Dangerous. | 危险。 | |
| `rating.meaning.GREY` | Colour text from docs/03-DANGER-CHECKS.md | Could not check. | 无法检查。 | |
| `rating.meaning.NOT_CHECKED` |  | Not yet checked. | 尚未检查。 | |
| `rating.detail.GREEN` |  | Every supported file was checked by all nine danger checks and none of them matched. This is not a guarantee: the checks look for known danger signs only. | 所有支持的文件都已通过全部九项危险检查，且没有任何匹配。这并不是保证：这些检查只查找已知的危险迹象。 | |
| `rating.detail.YELLOW` |  | At least one caution sign was found. Read the findings before you connect a wallet. | 发现了至少一个警示迹象。连接钱包前请先阅读检查结果。 | |
| `rating.detail.RED` |  | At least one danger sign was found. Do not enter a recovery phrase or connect a wallet. | 发现了至少一个危险迹象。请勿输入助记词，也不要连接钱包。 | |
| `rating.detail.GREY` |  | TapeVerdict could not finish checking this site, so it has no green, yellow or red result. Treat it with care. | TapeVerdict 未能完成对此网站的检查，因此没有绿色、黄色或红色结果。请谨慎对待。 | |
| `rating.detail.NOT_CHECKED` |  | This site was found on-chain but its files have not been checked yet. No rating exists. | 此网站已在链上被发现，但其文件尚未检查，因此还没有评级。 | |

## Fact values

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `fact.YES` |  | YES | 是 | |
| `fact.NO` |  | NO | 否 | |
| `fact.UNKNOWN` |  | UNKNOWN | 未知 | |

## Network names

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `chain.196` | Network name; normally not translated | X Layer | X Layer | |
| `chain.56` | Network name; normally not translated | BNB Smart Chain | BNB Smart Chain | |
| `chain.8453` | Network name; normally not translated | Base | Base | |
| `chain.other` |  | Chain {chain} | 链 {chain} | |

## Landing page (/)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `landing.eyebrow` |  | Danger checks for TapeOut sites on X Layer | X Layer 上 TapeOut 网站的危险检查 | |
| `landing.title` |  | Know what is behind a TapeOut site's rating. | 了解 TapeOut 网站评级背后的依据。 | |
| `landing.lead` |  | TapeVerdict inspects available TapeOut site files for known danger signs and shows the findings, evidence and inspection coverage behind each rating. | TapeVerdict 检查 TapeOut 网站可获取的文件，查找已知的危险迹象，并展示每个评级背后的检查结果、证据和检查覆盖范围。 | |
| `landing.cta.explore` |  | Explore Site Reports | 浏览网站报告 | |
| `landing.cta.how` |  | How It Works | 工作原理 | |
| `landing.results.title` |  | Five possible results | 五种可能的结果 | |
| `landing.results.sub` |  | Each result is shown with its colour, a symbol and words, so it never depends on colour alone. | 每种结果都同时用颜色、符号和文字显示，不会只依赖颜色。 | |
| `landing.state.GREEN` |  | Every supported file was checked by all nine danger checks and none matched. | 所有支持的文件都已通过全部九项危险检查，且没有任何匹配。 | |
| `landing.state.YELLOW` |  | At least one caution sign was found, such as an unlimited token approval. | 发现了至少一个警示迹象，例如无限额度的代币授权。 | |
| `landing.state.RED` |  | At least one danger sign was found, such as a request for a recovery phrase. | 发现了至少一个危险迹象，例如要求输入助记词。 | |
| `landing.state.GREY` |  | Checking could not finish, for example because files were missing or too large. | 检查未能完成，例如文件缺失或过大。 | |
| `landing.state.NOT_CHECKED.text` |  | No inspection has been completed yet. | 尚未完成任何检查。 | |
| `landing.state.NOT_CHECKED` |  | The site was found on-chain but its files have not been checked. | 此网站已在链上被发现，但其文件尚未检查。 | |
| `landing.results.note` |  | A rating reflects the inspection results and the coverage available when the site was last checked. Green means no known danger signs were found in the files that could be checked. It is not a guarantee, and every report shows what was and was not inspected. | 评级反映的是最近一次检查时的检查结果和可覆盖的范围。绿色表示在可检查的文件中未发现已知的危险迹象。这不是保证，每份报告都会说明哪些内容已检查、哪些未检查。 | |
| `landing.how.title` |  | How it works | 工作原理 | |
| `landing.how.sub` |  | TapeVerdict reads the files a site stores on TapeOut. It does not run the site's code. | TapeVerdict 读取网站存储在 TapeOut 上的文件，不会运行网站的代码。 | |
| `landing.step1.title` |  | Inspect | 检查 | |
| `landing.step1.text` |  | TapeVerdict checks available site files for known danger signs. | TapeVerdict 检查网站可获取的文件，查找已知的危险迹象。 | |
| `landing.step2.title` |  | Review evidence | 查看证据 | |
| `landing.step2.text` |  | Findings include the relevant check, file and supporting evidence. | 每条检查结果都包含对应的检查项、文件和证据。 | |
| `landing.step3.title` |  | Understand the result | 理解结果 | |
| `landing.step3.text` |  | The report shows the rating together with incomplete or skipped inspection work. | 报告在显示评级的同时，也会列出未完成或被跳过的检查。 | |
| `landing.how.note` |  | The checks look for specific, known danger signs. They are not a complete security audit. | 这些检查只查找特定的已知危险迹象，并不是完整的安全审计。 | |
| `landing.how.more` |  | Read exactly what each check looks for | 查看每项检查的具体内容 | |
| `landing.badge.title` |  | Show your rating with a badge | 用徽章展示您的评级 | |
| `landing.badge.text` |  | Site owners can embed a small badge that shows their current TapeVerdict result and links to the full report. It updates when the result changes. | 网站所有者可以嵌入一个小徽章，显示当前的 TapeVerdict 结果并链接到完整报告。结果变化时徽章会随之更新。 | |
| `landing.badge.example` |  | Example of the badge design | 徽章样式示例 | |
| `landing.badge.exampleAlt` |  | Example of the badge design: TapeVerdict, No danger signs found | 徽章样式示例：TapeVerdict，未发现危险迹象 | |

## Site list (/sites)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `sites.meta` |  | Explore sites | 浏览网站 | |
| `sites.eyebrow` |  | Danger checks for TapeOut sites | TapeOut 网站危险检查 | |
| `sites.title` |  | Check a TapeOut site before you connect your wallet. | 连接钱包前，先检查 TapeOut 网站。 | |
| `sites.intro` |  | TapeOut proves a site's files were not changed. TapeVerdict reads those files and looks for danger signs, such as requests for your recovery phrase or unlimited token approvals. | TapeOut 可以证明网站的文件没有被篡改。TapeVerdict 读取这些文件，查找危险迹象，例如索要助记词或请求无限额度的代币授权。 | |
| `sites.results` |  | Results | 结果 | |
| `sites.resultsOn` |  | Results on {chain} | {chain} 上的结果 | |
| `sites.known` |  | {count} sites known | 已知 {count} 个网站 | |
| `sites.knownOn` |  | {count} sites known on {chain} | {chain} 上已知 {count} 个网站 | |
| `sites.totalsLabel` |  | Sites by result | 按结果分类的网站 | |
| `sites.totalsNote` |  | Not checked sites were found on-chain but have no result yet. They are not counted in any colour. | “未检查”的网站已在链上被发现，但还没有结果，不计入任何颜色。 | |
| `sites.all` |  | All sites | 全部网站 | |
| `sites.showing` |  | Showing {shown} of {total} sites | 显示 {shown} / {total} 个网站 | |
| `sites.filter.label` |  | Filter sites | 筛选网站 | |
| `sites.filter.chain` |  | Chain | 链 | |
| `sites.filter.allChains` |  | All chains | 全部链 | |
| `sites.filter.result` |  | Result | 结果 | |
| `sites.filter.allResults` |  | All results | 全部结果 | |
| `sites.filter.text` |  | Name or address contains | 名称或地址包含 | |
| `sites.filter.apply` |  | Apply | 应用 | |
| `sites.filter.clear` |  | Clear | 清除 | |
| `sites.empty` |  | No sites match these filters. | 没有符合这些筛选条件的网站。 | |
| `sites.showAll` |  | Show all sites | 显示全部网站 | |
| `sites.unnamed` |  | Unnamed site | 未命名网站 | |
| `sites.notActive` |  | Not active | 未激活 | |
| `sites.checked` |  | Checked {date} | 检查于 {date} | |
| `sites.neverChecked` |  | Never checked | 从未检查 | |

## Search results (/lookup)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `lookup.meta` |  | Look up a site | 查询网站 | |
| `lookup.title.empty` |  | Look up a site | 查询网站 | |
| `lookup.title.notFound` |  | Site not found | 未找到网站 | |
| `lookup.title.couldNot` |  | We could not find that site | 找不到该网站 | |
| `lookup.title.matches` |  | {count} sites match “{query}” | 有 {count} 个网站与“{query}”匹配 | |
| `lookup.noRecord` |  | TapeVerdict has no record of {address} on {chain}. | TapeVerdict 没有 {chain} 上 {address} 的记录。 | |
| `lookup.mayNotExist` |  | It may not exist, it may not have an open site, or it may have been created after the latest site discovery. | 该网站可能不存在、尚未开通，或者是在最近一次网站发现之后才创建的。 | |
| `lookup.xlayerOnly` |  | TapeVerdict currently lists X Layer sites only. | TapeVerdict 目前只收录 X Layer 上的网站。 | |
| `lookup.noContainer` |  | No known site uses the container address {container}. | 没有已知网站使用容器地址 {container}。 | |
| `lookup.youSearched` |  | You searched for {query}. | 您搜索的是 {query}。 | |
| `lookup.browse` |  | Browse all sites | 浏览全部网站 | |

## Address messages

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `query.empty` |  | Type or paste a TapeOut site address. | 请输入或粘贴 TapeOut 网站地址。 | |
| `query.too-long` |  | That is too long to be a TapeOut site address. | 内容过长，不是有效的 TapeOut 网站地址。 | |
| `query.invalid-number` |  | That looks like a gateway address, but its numbers are not valid. | 这看起来像网关地址，但其中的数字无效。 | |
| `query.invalid-address` |  | That looks like a TapeOut address, but it is not valid. | 这看起来像 TapeOut 地址，但它无效。 | |
| `query.not-an-address` |  | That is not a TapeOut site address, and no site name matches it. | 这不是 TapeOut 网站地址，也没有匹配的网站名称。 | |
| `query.unknown-network` |  | That address is for a network TapeVerdict does not know. | 该地址属于 TapeVerdict 不支持的网络。 | |
| `query.processor-contract` |  | Addresses written as a processor contract with #ID cannot be looked up here. Use the site name instead, for example 1.2.344.tape. | 这里无法查询“处理器合约 + #ID”形式的地址。请改用网站名称，例如 1.2.344.tape。 | |

## Page not found

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `notFound.title` |  | Page not found | 页面不存在 | |
| `notFound.text` |  | That page does not exist. To check a site, enter its address below. | 该页面不存在。如需检查网站，请在下方输入地址。 | |

## Error page

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `error.title` |  | Results are unavailable right now | 暂时无法获取结果 | |
| `error.text` |  | TapeVerdict could not read its stored results. Nothing about any site has changed. Please try again in a moment. | TapeVerdict 无法读取已保存的结果。所有网站的信息均未改变。请稍后重试。 | |
| `error.retry` |  | Try again | 重试 | |
| `error.home` |  | Home | 首页 | |

## Unknown site

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `unknownSite.title` |  | We could not find that site | 找不到该网站 | |

## Site report (/site/…)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `report.metaTitle` |  | {address} report | {address} 报告 | |
| `report.metaFallback` |  | Site report | 网站报告 | |
| `report.back` |  | ← All sites | ← 全部网站 | |
| `report.active` |  | Active | 已激活 | |
| `report.notActive` |  | Not active | 未激活 | |
| `report.unnamed` |  | Unnamed site | 未命名网站 | |
| `report.open` |  | Open site | 打开网站 | |
| `report.openSr` |  |  (opens {host} in a new tab) | （在新标签页中打开 {host}） | |
| `report.openNote` |  | Opens {host}. TapeVerdict does not load the site itself. | 将打开 {host}。TapeVerdict 本身不会加载该网站。 | |
| `report.result` |  | Result | 结果 | |
| `report.reviewed.title` |  | Reviewed by hand | 人工复核 | |
| `report.reviewed.set` |  | A reviewer set this result to {colour}. | 复核人员将此结果设为{colour}。 | |
| `report.reviewed.auto` |  | The automatic result was {colour}. | 自动检查的结果为{colour}。 | |
| `report.reviewed.noNote` |  | No reviewer note was recorded. | 没有记录复核说明。 | |
| `report.reviewed.by` |  | Reviewed by {reviewer} on {date}. | 复核人：{reviewer}，日期：{date}。 | |
| `report.reviewed.on` |  | Reviewed on {date}. | 复核日期：{date}。 | |
| `report.reviewed.stillIncomplete` |  | The hand review sets the result only. The automatic check below is still incomplete. | 人工复核只改变结果。下方的自动检查仍未完成。 | |
| `report.reviewed.detail` |  | A reviewer set this result by hand. The note below explains why; the automatic findings are listed under it. | 此结果由复核人员手动设定。原因见下方说明，自动检查的结果列在其后。 | |
| `report.pastReview.title` |  | Earlier hand review note | 此前的人工复核说明 | |
| `report.pastReview.text` |  | This note is kept for history. The hand review no longer changes the result. | 此说明仅作历史记录保留，该人工复核已不再影响结果。 | |
| `report.findings` |  | Findings | 检查结果 | |
| `report.findings.notChecked` |  | This site has not been checked yet, so there are no findings and no result. It will be checked in a future scan. | 此网站尚未检查，因此没有检查结果，也没有评级。它会在之后的扫描中被检查。 | |
| `report.findings.noneComplete` |  | No danger signs were found in the checked files. | 已检查的文件中未发现危险迹象。 | |
| `report.findings.noneIncomplete` |  | No danger signs were found in the files that could be checked. Checking was incomplete, so this is not a green result. | 在可检查的文件中未发现危险迹象。但检查未完成，因此这不是绿色结果。 | |
| `report.findings.groupLabel` |  | {checkId}: {count} findings | {checkId}：{count} 条结果 | |
| `report.level.RED` |  | Danger | 危险 | |
| `report.level.YELLOW` |  | Caution | 警示 | |
| `report.findings.mismatch` |  | The stored report counted {stored} findings but {current} are current now. The site's files may have changed since it was last rated. It will be rechecked in the next scan. | 已保存的报告记录了 {stored} 条结果，但目前有效的为 {current} 条。网站文件可能在上次评级后发生了变化，将在下次扫描时重新检查。 | |
| `report.findings.older` |  | {count} older findings were found in earlier versions of the files and no longer count. | 有 {count} 条较早的结果来自文件的旧版本，已不再计入。 | |
| `report.findings.older.one` |  | 1 older finding was found in an earlier version of the files and no longer counts. | 有 1 条较早的结果来自文件的旧版本，已不再计入。 | |
| `report.facts` |  | Facts | 基本信息 | |
| `report.fact.wallet` |  | Uses a wallet | 使用钱包 | |
| `report.fact.onchain` |  | Fully on-chain | 完全上链 | |
| `report.fact.noGateway` |  | No TapeOut gateway record is available, so TapeVerdict never reports YES without it. | 目前没有可用的 TapeOut 网关记录，因此 TapeVerdict 不会在缺少该记录时显示“是”。 | |
| `report.fact.files` |  | Files checked | 已检查文件 | |
| `report.fact.filesChecked` |  | {checked} of {total} files checked by all nine checks | {total} 个文件中有 {checked} 个已通过全部九项检查 | |
| `report.fact.filesChecked.one` |  | {checked} of 1 file checked by all nine checks | 1 个文件中有 {checked} 个已通过全部九项检查 | |
| `report.fact.mediaSkipped` |  | {count} image or media files skipped | 跳过了 {count} 个图片或媒体文件 | |
| `report.fact.mediaSkipped.one` |  | 1 image or media file skipped | 跳过了 1 个图片或媒体文件 | |
| `report.fact.binarySkippedLegacy` | Older reports: the skipped files' content was not identified | {count} files skipped as binary by their declared type | 按声明的类型跳过了 {count} 个二进制文件 | |
| `report.fact.binarySkippedLegacy.one` |  | 1 file skipped as binary by its declared type | 按声明的类型跳过了 1 个二进制文件 | |
| `report.fact.otherBinarySkipped` |  | {count} other binary files skipped (content identified as a known binary format) | 跳过了 {count} 个其他二进制文件（内容已识别为已知的二进制格式） | |
| `report.fact.otherBinarySkipped.one` |  | 1 other binary file skipped (content identified as a known binary format) | 跳过了 1 个其他二进制文件（内容已识别为已知的二进制格式） | |
| `report.fact.notInspectedExecutable` |  | {count} WebAssembly files not inspected (no inspected code was found to use them) | {count} 个 WebAssembly 文件未检查（未发现已检查的代码使用它们） | |
| `report.fact.notInspectedExecutable.one` |  | 1 WebAssembly file not inspected (no inspected code was found to use it) | 1 个 WebAssembly 文件未检查（未发现已检查的代码使用它） | |
| `report.fact.notInspectedArchive` |  | {count} archives not inspected (no inspected code was found to extract them) | {count} 个压缩包未检查（未发现已检查的代码解压它们） | |
| `report.fact.notInspectedArchive.one` |  | 1 archive not inspected (no inspected code was found to extract it) | 1 个压缩包未检查（未发现已检查的代码解压它） | |
| `report.fact.notInspectedCompressed` |  | {count} compressed files not inspected (no inspected code was found to decompress them) | {count} 个压缩文件未检查（未发现已检查的代码解压它们） | |
| `report.fact.notInspectedCompressed.one` |  | 1 compressed file not inspected (no inspected code was found to decompress it) | 1 个压缩文件未检查（未发现已检查的代码解压它） | |
| `report.fact.notCheckedFiles` |  | {count} not checked | {count} 个未检查 | |
| `report.fact.checkedSize` |  | Checked size: {size} | 已检查大小：{size} | |
| `report.fact.noFilesChecked` |  | No files have been checked. | 尚未检查任何文件。 | |
| `report.fact.size` |  | Total size | 总大小 | |
| `report.fact.sizeValue` |  | {size} in {count} listed files | 共 {count} 个文件，{size} | |
| `report.fact.sizeValue.one` |  | {size} in 1 listed file | 共 1 个文件，{size} | |
| `report.fact.notListed` |  | Files have not been listed yet. | 尚未列出文件。 | |
| `report.fact.noFiles` |  | No files are recorded. | 没有文件记录。 | |
| `report.fact.lastChanged` |  | Last changed | 最近更改 | |
| `report.fact.lastChecked` |  | Last checked | 最近检查 | |
| `report.fact.unknownDate` |  | Unknown | 未知 | |
| `report.fact.never` |  | Never | 从未 | |
| `report.evidence` |  | Evidence ({count}) | 证据（{count}） | |
| `report.more` |  | and {count} more | 另有 {count} 条 | |
| `report.inspection.title` |  | How complete the check was | 检查完整度 | |
| `report.inspection.complete` |  | Complete. Every supported file was read, verified against TapeOut's fingerprint and checked by all nine danger checks. | 完整。所有支持的文件都已读取、通过 TapeOut 指纹验证，并经过全部九项危险检查。 | |
| `report.inspection.incomplete` |  | Incomplete. {count} problems stopped a full check, so the result cannot be green. | 不完整。有 {count} 个问题导致检查未能全部完成，因此结果不可能是绿色。 | |
| `report.inspection.incomplete.one` |  | Incomplete. 1 problem stopped a full check, so the result cannot be green. | 不完整。有 1 个问题导致检查未能全部完成，因此结果不可能是绿色。 | |
| `report.inspection.hidden` |  | and {count} more not shown. | 另有 {count} 条未显示。 | |
| `report.reportMistake` |  | Think this result is wrong? Report a mistake. | 认为结果有误？报告错误。 | |
| `report.file.VERIFIED` |  | Read and verified | 已读取并验证 | |
| `report.file.SKIPPED_BINARY` |  | Skipped: image or media file | 已跳过：图片或媒体文件 | |
| `report.file.SKIPPED_UNSUPPORTED` |  | Not inspected: unsupported file type | 未检查：不支持的文件类型 | |
| `report.file.SKIPPED_TOO_LARGE` |  | Not inspected: over the size limit | 未检查：超过大小限制 | |
| `report.file.SKIPPED_INACTIVE` |  | Not read: site not active | 未读取：网站未激活 | |
| `report.file.INTEGRITY_FAILED` |  | Failed TapeOut's integrity check | 未通过 TapeOut 完整性校验 | |
| `report.file.PENDING` |  | Not read yet | 尚未读取 | |
| `report.file.other` |  | Other ({status}) | 其他（{status}） | |
| `report.file.NOT_CONTENT_CHECKED` |  | Not inspected: no type information and content not yet identified | 未检查：没有类型信息，内容尚未识别 | |
| `report.file.NOT_CONTENT_CHECKED_DECLARED` |  | Not inspected: declared compressed, archive or executable content not yet identified | 未检查：声明为压缩、归档或可执行内容，内容尚未识别 | |
| `report.file.SKIPPED_BINARY_VERIFIED` |  | Skipped: content identified as a known binary format | 已跳过：内容已识别为已知的二进制格式 | |
| `report.file.SKIPPED_EXECUTABLE` |  | Not inspected: WebAssembly, not used by inspected code | 未检查：WebAssembly，未被已检查的代码使用 | |
| `report.file.SKIPPED_EXECUTABLE_USED` |  | Not inspected: WebAssembly loaded by the site's code | 未检查：被网站代码加载的 WebAssembly | |
| `report.file.SKIPPED_ARCHIVE` |  | Not inspected: archive, not extracted by inspected code | 未检查：压缩包，未被已检查的代码解压 | |
| `report.file.SKIPPED_ARCHIVE_USED` |  | Not inspected: archive extracted by the site's code | 未检查：被网站代码解压的压缩包 | |
| `report.file.SKIPPED_COMPRESSED` |  | Not inspected: compressed data, not decompressed by inspected code | 未检查：压缩数据，未被已检查的代码解压 | |
| `report.file.SKIPPED_COMPRESSED_USED` |  | Not inspected: compressed content the site's code decompresses and uses | 未检查：网站代码会解压并使用的压缩内容 | |
| `report.file.SKIPPED_UNSUPPORTED_TEXT` |  | Not inspected: text in a format the checks cannot read | 未检查：检查无法读取的文本格式 | |
| `report.file.SKIPPED_AMBIGUOUS` |  | Not inspected: content not recognised | 未检查：无法识别的内容 | |
| `report.reason.GREEN` |  | No danger signs found. Every supported file was checked by all nine danger checks. | 未发现危险迹象。所有支持的文件都已通过全部九项危险检查。 | |
| `report.reason.YELLOW` |  | Be careful. {yellow} YELLOW danger signs found. | 请小心。发现 {yellow} 个黄色警示迹象。 | |
| `report.reason.RED` |  | Dangerous. {red} RED danger signs found. | 危险。发现 {red} 个红色危险迹象。 | |
| `report.reason.REDYELLOW` |  | Dangerous. {red} RED and {yellow} YELLOW danger signs found. | 危险。发现 {red} 个红色危险迹象和 {yellow} 个黄色警示迹象。 | |
| `report.reason.GREY` |  | Could not check. Inspection was incomplete ({problems} problems). | 无法检查。检查未完成（{problems} 个问题）。 | |
| `report.reason.GREYYELLOW` |  | Could not check. Inspection was incomplete ({problems} problems). {yellow} YELLOW danger signs were still found and are listed. | 无法检查。检查未完成（{problems} 个问题）。仍发现 {yellow} 个黄色警示迹象，已在下方列出。 | |
| `report.reason.incompleteSuffix` |  |  Inspection was incomplete ({problems} problems), so not every file was checked. | 检查未完成（{problems} 个问题），因此并非所有文件都已检查。 | |
| `report.file.MISSING_FINGERPRINT` |  | Not read: the manifest gives no fingerprint to verify against | 未读取：文件清单未提供可用于验证的指纹 | |
| `report.file.INCOMPLETE` |  | Not read: retrieval returned incomplete content | 未读取：获取到的内容不完整 | |
| `report.file.FAILED_RETRIEVAL` |  | Not read: retrieval failed | 未读取：获取失败 | |
| `report.file.INVALID_UTF8` |  | Not inspected: declared as text but not valid text | 未检查：声明为文本，但不是有效文本 | |
| `report.file.DRY_RUN` |  | Not read: trial run only, nothing stored | 未读取：仅为试运行，未保存任何内容 | |
| `report.file.SKIPPED_COMPRESSED_APP` |  | Not inspected: compressed application content (decompressed content not yet inspected) | 未检查：压缩的应用内容（解压后的内容尚未检查） | |
| `report.file.SKIPPED_COMPRESSED_DATA` |  | Skipped: compressed data, decompressed and identified as passive data | 已跳过：压缩数据，已解压并识别为被动数据 | |
| `report.file.SKIPPED_OBSOLETE_RELEASE` |  | Skipped: content of an obsolete release, no longer used by the site | 已跳过：旧版本的内容，网站已不再使用 | |
| `report.file.PAYLOAD_FAMILY_UNRESOLVED` |  | Not inspected: part of the site's compressed application files, but no verified reference to it was found | 未检查：属于网站的压缩应用文件，但未找到对它的已验证引用 | |
| `report.file.PAYLOAD_UNRESOLVED` |  | Not inspected: compressed content that could not be accounted for | 未检查：无法确认用途的压缩内容 | |
| `report.file.MANIFEST_HASH_MISMATCH` |  | Not inspected: does not match the hash its manifest declares | 未检查：与其清单声明的哈希不一致 | |
| `report.file.DECOMPRESSION_FAILED` |  | Not inspected: could not be decompressed (malformed or truncated) | 未检查：无法解压（格式错误或被截断） | |
| `report.file.DECOMPRESSED_TOO_LARGE` |  | Not inspected: decompresses beyond the size limit | 未检查：解压后超过大小限制 | |
| `report.file.DECODER_UNSUPPORTED` |  | Not inspected: compressed in a format with no approved decoder | 未检查：压缩格式没有经过批准的解码器 | |
| `report.file.GRAPH_LIMIT_REACHED` |  | Not inspected: payload tracing stopped at a work limit | 未检查：载荷追踪达到工作量上限而停止 | |
| `report.file.INSPECTED_DECOMPRESSED` |  | Decompressed content checked by all nine checks | 解压后的内容已通过全部九项检查 | |
| `report.fact.notInspectedObsolete` |  | {count} files of obsolete releases skipped | 跳过了 {count} 个旧版本文件 | |
| `report.fact.notInspectedObsolete.one` |  | 1 file of an obsolete release skipped | 跳过了 1 个旧版本文件 | |
| `report.wallet.unresolved` |  | {count} wallet calls whose ownership could not be established | {count} 个无法确定归属的钱包调用 | |
| `report.wallet.capability` |  | {count} wallet capability items (not wallet use) | {count} 项钱包相关能力（不属于使用钱包） | |
| `report.graph.title` |  | Compressed and embedded payloads | 压缩和嵌入的载荷 | |
| `report.graph.intro` |  | The payload graph traces compressed and embedded files from the site's verified code to find which ones hold application code. | 载荷图从网站已验证的代码出发，追踪压缩和嵌入的文件，找出其中哪些包含应用代码。 | |
| `report.graph.notChecks` |  | A complete graph only means every application payload was accounted for. It does not mean that code passed the checks, and decompressing a file is not inspecting it. | 载荷图完整只表示每个应用载荷都已找到出处，并不表示其中的代码通过了检查；解压文件也不等于检查文件。 | |
| `report.graph.status.COMPLETE` |  | Every payload accounted for | 所有载荷均已找到出处 | |
| `report.graph.status.PARTIAL` |  | Not every payload accounted for | 并非所有载荷都已找到出处 | |
| `report.graph.status.NOT_RUN` |  | Not traced | 未追踪 | |
| `report.graph.applicationNodes` |  | Application payloads found | 发现的应用载荷 | |
| `report.graph.uninspectedNodes` |  | Application payloads not yet inspected | 尚未检查的应用载荷 | |
| `report.graph.derivedFiles` |  | Files with decompressed content fully checked | 解压后内容已全部检查的文件 | |
| `report.graph.derivedFilesValue` |  | {complete} of {files} | {files} 个中的 {complete} 个 | |
| `report.graph.derivedUnits` |  | Decompressed or embedded units checked | 已检查的解压或嵌入单元 | |
| `report.graph.reasons` |  | {count} payloads could not be accounted for: | 有 {count} 个载荷无法找到出处： | |
| `report.graph.reasons.one` |  | 1 payload could not be accounted for: | 有 1 个载荷无法找到出处： | |
| `report.graph.reason.CHILD_MISSING` |  | A referenced file is not in the site's file list. | 被引用的文件不在网站的文件列表中。 | |
| `report.graph.reason.CHILD_UNSAFE` |  | A reference points outside the site or uses an unusable path. | 某个引用指向网站之外，或使用了无法处理的路径。 | |
| `report.graph.reason.CHILD_AMBIGUOUS` |  | A reference matches more than one file. | 某个引用匹配到多个文件。 | |
| `report.graph.reason.CHILD_UNVERIFIED` |  | A referenced file has no verified content. | 被引用的文件没有经过验证的内容。 | |
| `report.graph.reason.CHILD_CONTENT_UNRESOLVED` |  | A referenced file's content could not be identified. | 无法识别被引用文件的内容。 | |
| `report.graph.reason.STORED_CONTENT_UNAVAILABLE` |  | The stored content needed to trace this payload is not available. | 追踪此载荷所需的存储内容不可用。 | |
| `report.graph.reason.MANIFEST_HASH_MISMATCH` |  | A file does not match the hash its manifest declares. | 某个文件与其清单声明的哈希不一致。 | |
| `report.graph.reason.DECOMPRESSION_FAILED` |  | A payload could not be decompressed. | 某个载荷无法解压。 | |
| `report.graph.reason.CONTAINER_INVALID` |  | A container file is malformed. | 某个容器文件格式错误。 | |
| `report.graph.reason.DECODER_UNSUPPORTED` |  | A payload uses a format with no approved decoder. | 某个载荷使用的格式没有经过批准的解码器。 | |
| `report.graph.reason.ENCODING_CONFLICT` |  | A payload's declared and actual encodings disagree. | 某个载荷声明的编码与实际编码不一致。 | |
| `report.graph.reason.LIMIT` |  | Tracing stopped at a work limit. | 追踪达到工作量上限而停止。 | |
| `report.graph.reason.FAMILY_UNRESOLVED` |  | A file in a group of application payloads is never referenced. | 一组应用载荷中的某个文件从未被引用。 | |
| `report.graph.reason.PAYLOAD_UNRESOLVED` |  | A compressed file could not be accounted for. | 某个压缩文件无法找到出处。 | |
| `report.graph.reason.DYNAMIC_REFERENCE_UNRESOLVED` |  | The code builds a file reference at run time that could not be resolved. | 代码在运行时生成的文件引用无法解析。 | |
| `report.graph.reason.DECLARED_MEDIA_ENCODED` |  | A file declared as media holds encoded content. | 某个声明为媒体的文件包含编码内容。 | |
| `report.graph.reason.GRAPH_ERROR` |  | Tracing stopped because of an internal error. | 追踪因内部错误而停止。 | |
| `report.graph.reason.GRAPH_NOT_RUN` |  | The payload graph was not built. | 未构建载荷图。 | |
| `report.graph.reason.other` |  | Another tracing problem. | 其他追踪问题。 | |
| `report.integrity.unavailable` |  | Details of decompressed or embedded content are not shown: this report has no integrity record for them, so they need a refreshed inspection. The rating itself is unchanged. | 未显示解压或嵌入内容的详情：本报告没有这些内容的完整性记录，需要重新检查后才能显示。评级本身不受影响。 | |
| `report.integrity.unavailableUnits` |  | The rating counted {count} decompressed units. | 评级计入了 {count} 个解压单元。 | |
| `report.integrity.unavailableUnits.one` |  | The rating counted 1 decompressed unit. | 评级计入了 1 个解压单元。 | |
| `report.integrity.failed` |  | Some details of decompressed or embedded content could not be verified against the rating's integrity record, so they are not shown. The rating itself is unchanged. | 部分解压或嵌入内容的详情无法与评级的完整性记录核对一致，因此未显示。评级本身不受影响。 | |
| `report.integrity.omitted` |  | Not shown: {units} decompressed units and {findings} findings counted by the rating. | 未显示：评级计入的 {units} 个解压单元和 {findings} 条检查结果。 | |
| `report.integrity.redSuppressed` |  | {count} RED findings counted by the rating are not shown in detail, because their details could not be verified. The RED rating stands. | 评级计入的 {count} 条红色结果因详情无法核实而未详细显示。红色评级维持不变。 | |
| `report.integrity.redSuppressed.one` |  | 1 RED finding counted by the rating is not shown in detail, because its details could not be verified. The RED rating stands. | 评级计入的 1 条红色结果因详情无法核实而未详细显示。红色评级维持不变。 | |
| `report.integrity.redKept` |  | RED findings whose details were verified on their own are still shown in the findings above. | 详情已单独核实的红色结果仍显示在上方的检查结果中。 | |
| `report.integrity.truncated` |  | The rating's integrity record lists only part of the files with decompressed content; details for the rest are not shown. | 评级的完整性记录只列出了部分含解压内容的文件，其余文件的详情未显示。 | |
| `report.integrity.notCounted` |  | Also not shown: {units} decompressed units and {findings} findings that the rating did not count (out of date or incomplete). | 同样未显示：评级未计入的 {units} 个解压单元和 {findings} 条检查结果（已过期或不完整）。 | |
| `report.integrity.findingsHidden` |  | {count} findings counted by the rating are not shown because their details could not be verified (see the decompressed-content section below). | 评级计入的 {count} 条检查结果因详情无法核实而未显示（见下方解压内容部分）。 | |
| `report.derived.title` |  | Decompressed and embedded content | 解压和嵌入的内容 | |
| `report.derived.intro` |  | These units were decompressed or extracted from the site's verified files and inspected with the same nine checks. Their bytes are not stored on-chain; they come from an original file whose fingerprint TapeOut verified. | 这些单元是从网站已验证的文件中解压或提取出来的，并使用同样的九项检查进行了检查。它们的字节不存储在链上，而是来自一个指纹已由 TapeOut 验证的原始文件。 | |
| `report.derived.notInspectionByDefault` |  | Only units shown as "All nine checks complete" were fully inspected. Decompressing content is not the same as inspecting it. | 只有标为“九项检查全部完成”的单元才经过了完整检查。解压内容不等于检查内容。 | |
| `report.derived.fileLabel` |  | Content derived from {path} | 来自 {path} 的内容 | |
| `report.derived.onChainHash` |  | On-chain fingerprint of the original file | 原始文件的链上指纹 | |
| `report.derived.onChainHashNote` |  | Verified against TapeOut. | 已与 TapeOut 核对。 | |
| `report.derived.derivedHash` |  | SHA-256 of the derived content | 派生内容的 SHA-256 | |
| `report.derived.derivedHashNote` |  | Identifies the decompressed bytes only. It is not an on-chain fingerprint; integrity comes from the original file. | 仅用于标识解压后的字节，不是链上指纹；其完整性来自原始文件。 | |
| `report.derived.derivedHashNoteContainer` |  | Identifies this entry's bytes only. It is not an on-chain fingerprint; integrity comes from the verified outer container. | 仅用于标识此条目的字节，不是链上指纹；其完整性来自已验证的外层容器。 | |
| `report.derived.hashUnknown` |  | Not recorded | 未记录 | |
| `report.derived.derivation` |  | How it was derived | 派生方式 | |
| `report.derived.basis` |  | Why it can be trusted | 可信依据 | |
| `report.derived.basis.decoded-from-verified-file` |  | Decoded from a file verified on-chain | 从链上已验证的文件解码 | |
| `report.derived.basis.entry-of-verified-container` |  | An entry of a container file verified on-chain | 链上已验证的容器文件中的条目 | |
| `report.derived.basis.other` |  | Other basis | 其他依据 | |
| `report.derived.size` |  | Size after decompression | 解压后的大小 | |
| `report.derived.step.gzip` |  | gzip | gzip 压缩 | |
| `report.derived.step.zlib` |  | zlib | zlib 压缩 | |
| `report.derived.step.raw-deflate` |  | raw deflate | 原始 deflate | |
| `report.derived.step.brotli` |  | Brotli | Brotli 压缩 | |
| `report.derived.step.tapepack-entry` |  | TapePack entry | TapePack 条目 | |
| `report.derived.step.none` |  | none (embedded as-is) | 无（按原样嵌入） | |
| `report.derived.step.other` |  | other | 其他 | |
| `report.derived.tag` |  | In decompressed content | 位于解压内容中 | |
| `report.derived.lineColumn` |  | line {line}, column {column} | 第 {line} 行，第 {column} 列 | |
| `report.derived.inspectionComplete` |  | All nine checks complete | 九项检查全部完成 | |
| `report.derived.inspectionIncomplete` |  | Inspection incomplete | 检查未完成 | |
| `report.derived.findingCount` |  | {count} findings | {count} 条结果 | |
| `report.derived.findingCount.one` |  | 1 finding | 1 条结果 | |
| `report.derived.allChecksComplete` |  | All nine checks completed on this content. | 九项检查均已在此内容上完成。 | |
| `report.derived.checksNotComplete` |  | Checks not completed: | 未完成的检查： | |
| `report.derived.check.COMPLETE` |  | complete | 已完成 | |
| `report.derived.check.LIMITED` |  | stopped at a work limit | 达到工作量上限 | |
| `report.derived.check.FAILED` |  | failed | 失败 | |
| `report.derived.check.NOT_RUN` |  | not run | 未运行 | |
| `report.derived.findingsTruncated` |  | Showing {shown} of {count} findings in this content. | 此内容中共有 {count} 条结果，显示其中 {shown} 条。 | |
| `report.derived.provenance` |  | Where this content comes from | 此内容的来源 | |
| `report.derived.container` |  | Container: | 容器： | |
| `report.derived.entry` |  | entry: | 条目： | |
| `report.derived.parents` |  | Referenced from {count} places: | 被 {count} 处引用： | |
| `report.derived.parents.one` |  | Referenced from 1 place: | 被 1 处引用： | |
| `report.derived.rootPaths` |  | {count} paths from the site's entry files: | 从网站入口文件出发的 {count} 条路径： | |
| `report.derived.rootPaths.one` |  | 1 path from the site's entry files: | 从网站入口文件出发的 1 条路径： | |
| `report.derived.noProvenance` |  | No reference path was recorded. | 未记录引用路径。 | |
| `report.derived.provenanceTruncated` |  | Only part of the recorded provenance is shown. | 仅显示部分已记录的来源信息。 | |
| `report.derived.unitsTruncated` |  | Showing {shown} of {count} units. | 共 {count} 个单元，显示其中 {shown} 个。 | |

## Inspection problems (report)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `problem.SITE_INACTIVE` |  | The site is not active, so its files could not be checked. | 网站未激活，因此无法检查其文件。 | |
| `problem.INVENTORY_UNKNOWN` |  | No completed file inventory has been recorded for this site. | 尚未记录此网站的完整文件清单。 | |
| `problem.INVENTORY_EMPTY` |  | The manifest returned no files, and an empty manifest cannot be confirmed as a genuinely empty site. | 文件清单为空，无法确认该网站确实没有文件。 | |
| `problem.INVENTORY_OTHER` |  | The latest file inventory was not complete ({status}). | 最新的文件清单不完整（{status}）。 | |
| `problem.NO_FILES` |  | No current files were found, so nothing could be checked. | 未找到当前文件，因此没有可检查的内容。 | |
| `problem.CHECKS_UNAVAILABLE` |  | Not all nine danger checks are available. | 九项危险检查并非全部可用。 | |
| `problem.FILE_UNSUPPORTED` |  | {path} has an unsupported or unrecognised file type and could not be inspected. | {path} 的文件类型不受支持或无法识别，无法检查。 | |
| `problem.FILE_TOO_LARGE` |  | {path} exceeds the size limit and was not inspected. | {path} 超过大小限制，未被检查。 | |
| `problem.FILE_NOT_VERIFIED` |  | {path} has no verified stored content. | {path} 没有经过验证的存储内容。 | |
| `problem.FILE_UNSUPPORTED_TEXT` |  | {path} is readable text in a format the nine danger checks cannot inspect. | {path} 是可读文本，但其格式无法由九项危险检查进行检查。 | |
| `problem.FILE_AMBIGUOUS_CONTENT` |  | {path} has content that is neither readable text nor a recognised file format, so it could not be inspected. | {path} 的内容既不是可读文本，也不是可识别的文件格式，因此无法检查。 | |
| `problem.FILE_COMPRESSED_USED` |  | {path} is compressed content that the site's own code decompresses and uses; its contents could not be inspected. | {path} 是网站自身代码会解压并使用的压缩内容，其中的内容无法检查。 | |
| `problem.FILE_ARCHIVE_USED` |  | {path} is an archive that the site's own code extracts; its contents could not be inspected. | {path} 是网站自身代码会解压的压缩包，其中的内容无法检查。 | |
| `problem.FILE_EXECUTABLE_USED` |  | {path} is WebAssembly code that the site's own code loads; it could not be inspected. | {path} 是网站自身代码会加载的 WebAssembly 代码，无法检查。 | |
| `problem.STORED_CONTENT_INVALID` |  | {path}: stored content could not be re-verified. | {path}：存储的内容无法重新验证。 | |
| `problem.CHECK_NOT_RUN` |  | {checkId} has not completed for the current content of {path}. | {checkId} 尚未对 {path} 的当前内容完成检查。 | |
| `problem.CHECK_FAILED` |  | {checkId} failed on {path}. | {checkId} 在 {path} 上运行失败。 | |
| `problem.CHECK_LIMIT_REACHED` |  | {checkId} reached a work limit on {path}, so a sign may have been missed. | {checkId} 在 {path} 上达到工作量上限，可能漏掉了迹象。 | |
| `problem.FILE_COMPRESSED_APP` |  | {path} is compressed application content reached by the site's payload graph; its decompressed content has not been inspected. | {path} 是网站载荷图中可到达的压缩应用内容，其解压后的内容尚未检查。 | |
| `problem.PAYLOAD_FAMILY_UNRESOLVED` |  | {path} belongs to the site's compressed application files, but no verified reference to it was found, so it could not be accounted for. | {path} 属于网站的压缩应用文件，但未找到对它的已验证引用，因此无法确认其用途。 | |
| `problem.PAYLOAD_UNRESOLVED` |  | {path} is compressed content that could not be accounted for. | {path} 是无法确认用途的压缩内容。 | |
| `problem.MANIFEST_HASH_MISMATCH` |  | {path} does not match the hash a verified manifest declares for it. | {path} 与已验证清单为其声明的哈希不一致。 | |
| `problem.DECOMPRESSION_FAILED` |  | {path} could not be decompressed or parsed (malformed, truncated or invalid content). | {path} 无法解压或解析（内容格式错误、被截断或无效）。 | |
| `problem.DECOMPRESSED_TOO_LARGE` |  | {path} decompresses beyond the per-file size limit. | {path} 解压后超过单个文件的大小限制。 | |
| `problem.DECODER_UNSUPPORTED` |  | {path} is compressed content the site uses, in a format with no approved decoder. | {path} 是网站使用的压缩内容，其格式没有经过批准的解码器。 | |
| `problem.GRAPH_LIMIT_REACHED` |  | {path} could not be traced within the payload-graph work limits. | {path} 无法在载荷图的工作量上限内完成追踪。 | |
| `problem.PAYLOAD_GRAPH_NOT_RUN` |  | {path} has not been traced by the payload graph for its current content, so whether the site's code uses it is unknown. | {path} 的当前内容尚未经过载荷图追踪，因此无法确定网站代码是否使用它。 | |
| `problem.PAYLOAD_PROVENANCE_INVALID` |  | {path} has a payload-graph record that is malformed or does not describe its current content. | {path} 的载荷图记录格式错误，或与其当前内容不符。 | |
| `problem.DERIVED_INSPECTION_INCOMPLETE` |  | {path} is compressed application content whose decompressed content has not completed all nine checks for its current content and rules. | {path} 是压缩的应用内容，其解压后的内容尚未按当前内容和规则完成全部九项检查。 | |
| `problem.PAYLOAD_GRAPH_INCOMPLETE` |  | The payload graph could not account for every application payload. | 载荷图无法确认每一个应用载荷的用途。 | |
| `problem.PAYLOAD_GRAPH_NOT_BUILT` |  | The payload graph was not built for this read. | 本次读取未构建载荷图。 | |

## Stored fact notes (report)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `note.Inspection was incomplete, so wallet use could not be ruled out` | Stored fact note (generated by the rating engine) | Inspection was incomplete, so wallet use could not be ruled out | 检查未完成，因此无法排除使用钱包的可能。 | |
| `note.Inspection was incomplete, so outside references could not be ruled out` | Stored fact note | Inspection was incomplete, so outside references could not be ruled out | 检查未完成，因此无法排除外部引用。 | |
| `note.Some external URLs could not be classified statically` | Stored fact note | Some external URLs could not be classified statically | 部分外部网址无法通过静态分析归类。 | |
| `note.Reads the blockchain only through the configured public nodes` | Stored fact note | Reads the blockchain only through the configured public nodes | 仅通过配置的公共节点读取区块链。 | |
| `note.The stored files reference something outside` | Stored fact note | The stored files reference something outside | 存储的文件引用了外部资源。 | |
| `note.The TapeOut gateway blocked an outside request while the site ran` | Stored fact note | The TapeOut gateway blocked an outside request while the site ran | 网站运行时，TapeOut 网关拦截了外部请求。 | |
| `note.The stored files reference nothing outside, but no TapeOut gateway record of blocked requests is available, so the runtime condition could not be verified` | Stored fact note | The stored files reference nothing outside, but no TapeOut gateway record of blocked requests is available, so the runtime condition could not be verified | 存储的文件未引用任何外部资源，但没有可用的 TapeOut 网关拦截记录，因此无法核实运行时的情况。 | |
| `note.The stored files reference nothing outside, but the TapeOut gateway record is incomplete, so the runtime condition could not be verified` | Stored fact note | The stored files reference nothing outside, but the TapeOut gateway record is incomplete, so the runtime condition could not be verified | 存储的文件未引用任何外部资源，但 TapeOut 网关记录不完整，因此无法核实运行时的情况。 | |
| `note.The stored files reference nothing outside and the TapeOut gateway confirmed no outside request was blocked` | Stored fact note | The stored files reference nothing outside and the TapeOut gateway confirmed no outside request was blocked | 存储的文件未引用任何外部资源，且 TapeOut 网关确认没有拦截任何外部请求。 | |
| `note.This site has not been checked yet.` |  | This site has not been checked yet. | 此网站尚未检查。 | |
| `note.No stored evidence.` |  | No stored evidence. | 没有已保存的证据。 | |
| `note.Stored data said yes without supporting evidence, so this is shown as unknown.` |  | Stored data said yes without supporting evidence, so this is shown as unknown. | 已保存的数据显示为“是”，但缺少证据支持，因此显示为未知。 | |
| `note.Wallet capability is present (for example an SDK or read-only provider queries), but no wallet account access or authorised wallet action was found` | Stored fact note | Wallet capability is present (for example an SDK or read-only provider queries), but no wallet account access or authorised wallet action was found | 存在钱包相关能力（例如 SDK 或只读的钱包接口查询），但未发现访问钱包账户或经授权的钱包操作。 | |
| `note.Wallet calls were found whose ownership (the application or a bundled library) could not be established, so wallet use could not be ruled out` | Stored fact note | Wallet calls were found whose ownership (the application or a bundled library) could not be established, so wallet use could not be ruled out | 发现了无法确定归属（应用本身还是打包的库）的钱包调用，因此无法排除使用钱包的可能。 | |

## Badge page (/badge)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `badge.meta` |  | Badge for site owners | 网站所有者徽章 | |
| `badge.title` |  | Show your TapeVerdict badge | 展示您的 TapeVerdict 徽章 | |
| `badge.intro` |  | Add a small badge to your site or README. It shows your site's current TapeVerdict result and links to the full report. It updates by itself when the result changes. | 在您的网站或 README 中加入一个小徽章。它显示网站当前的 TapeVerdict 结果并链接到完整报告，结果变化时会自动更新。 | |
| `badge.warn.title` |  | Before you add it to a TapeOut site: | 在 TapeOut 网站上使用前请注意： | |
| `badge.warn.loads` |  | the badge image loads from TapeVerdict's server, outside TapeOut. | 徽章图片从 TapeVerdict 的服务器加载，位于 TapeOut 之外。 | |
| `badge.warn.text` |  | That is an outside connection, so your site would no longer count as fully on-chain, and the TapeOut gateway may block or report the request. If staying fully on-chain matters to you, link to your report with plain text instead, or show the badge only in places outside TapeOut, such as a README. | 这属于外部连接，因此您的网站将不再算作完全上链，TapeOut 网关也可能拦截或记录该请求。如果保持完全上链对您很重要，请改用纯文本链接到报告，或只在 TapeOut 之外的地方（例如 README）展示徽章。 | |
| `badge.form.label` |  | Your site address | 您的网站地址 | |
| `badge.form.button` |  | Get badge | 获取徽章 | |
| `badge.yours` |  | Your badge | 您的徽章 | |
| `badge.alt` |  | TapeVerdict result for {address}: {meaning} | {address} 的 TapeVerdict 结果：{meaning} | |
| `badge.report` |  | Report: | 报告： | |
| `badge.snippet` |  | HTML snippet | HTML 代码 | |
| `badge.copy` |  | Copy snippet | 复制代码 | |
| `badge.copied` |  | Copied. | 已复制。 | |
| `badge.copyFallback` |  | Press Ctrl+C (or ⌘+C) to copy the selected text. | 请按 Ctrl+C（或 ⌘+C）复制选中的文字。 | |
| `badge.noPublicUrl` |  | This snippet uses the address you are viewing this page from ({base}), because no public address is configured for this TapeVerdict server (TAPEVERDICT_PUBLIC_URL). | 由于此 TapeVerdict 服务器没有配置公开地址（TAPEVERDICT_PUBLIC_URL），代码中使用的是您当前访问本页面的地址（{base}）。 | |
| `badge.imageOnly` |  | Image link only: | 仅图片链接： | |
| `badge.unknown` |  | TapeVerdict has no record of {address}. If you opened it recently, it may appear after the next site discovery. | TapeVerdict 没有 {address} 的记录。如果您是最近开通的，它可能会在下次网站发现后出现。 | |
| `badge.several` |  | Several sites match “{query}”. Enter the site address instead, for example 1.2.344.tape. | 有多个网站与“{query}”匹配。请改为输入网站地址，例如 1.2.344.tape。 | |
| `badge.noContainer` |  | No known site uses that container address. | 没有已知网站使用该容器地址。 | |
| `badge.developers` |  | Building an app? Read about the public links. | 正在开发应用？请阅读公开接口说明。 | |
| `badge.snippetAlt` | Alt text inside the copied HTML snippet; kept in English because it is pasted onto other sites | TapeVerdict result for {address} | TapeVerdict result for {address} | |

## How we check (/how-we-check)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `how.meta` |  | How we check | 检查方法 | |
| `how.title` |  | How TapeVerdict checks a site | TapeVerdict 如何检查网站 | |
| `how.intro` |  | TapeVerdict reads the text of a site's files as they are stored on TapeOut: HTML, JavaScript, CSS, JSON and SVG. Images and other media are skipped. Each file is verified against TapeOut's fingerprint, then nine checks look for known danger signs. Every finding names the file where it was found and keeps a short piece of evidence, so a person can confirm it. | TapeVerdict 读取网站存储在 TapeOut 上的文件文本：HTML、JavaScript、CSS、JSON 和 SVG。图片和其他媒体文件会被跳过。每个文件都会先通过 TapeOut 指纹验证，然后由九项检查查找已知的危险迹象。每条检查结果都会注明发现位置所在的文件，并保留一小段证据，方便人工核实。 | |
| `how.levels.title` |  | Two levels of sign | 两种迹象级别 | |
| `how.levels.red` |  | RED: a danger sign. Honest sites almost never do this. | 红色：危险迹象。正规网站几乎不会这样做。 | |
| `how.levels.yellow` |  | YELLOW: a caution sign. Many honest sites do this too, so read the finding before deciding. | 黄色：警示迹象。许多正规网站也会这样做，请先阅读检查结果再做判断。 | |
| `how.levels.rule` |  | Any RED sign gives a RED result. Otherwise any YELLOW sign gives YELLOW. If every supported file was checked and nothing was found, the result is GREEN. If checking could not finish, the result is GREY. When a clue is weak or unclear, no sign is raised; when unsure between RED and YELLOW, TapeVerdict chooses YELLOW. | 只要有一个红色迹象，结果就是红色；否则只要有一个黄色迹象，结果就是黄色。如果所有支持的文件都已检查且没有发现任何迹象，结果为绿色。如果检查未能完成，结果为灰色。线索微弱或不明确时不会标记迹象；在红色和黄色之间无法确定时，TapeVerdict 选择黄色。 | |
| `how.checks.red` |  | Danger checks (RED) | 危险检查（红色） | |
| `how.checks.yellow` |  | Caution checks (YELLOW) | 警示检查（黄色） | |
| `how.check.detects` |  | What it detects | 检测内容 | |
| `how.check.matters` |  | Why it matters | 为何重要 | |
| `how.check.honest` |  | Why an honest site might trigger it | 正规网站为何也可能触发 | |
| `how.check.notCounted` |  | Not counted | 不计入 | |
| `how.check.shown` |  | Sentence shown on reports | 报告中显示的句子 | |
| `how.not.title` |  | What TapeVerdict does not check | TapeVerdict 不检查的内容 | |
| `how.not.contracts` |  | Smart contracts. TapeVerdict does not audit the smart contracts a site talks to, or any other contract. | 智能合约。TapeVerdict 不审计网站所调用的智能合约，也不审计任何其他合约。 | |
| `how.not.run` |  | Live behaviour. TapeVerdict never runs a site's code or opens it in a browser, so it cannot see what the site does at run time, such as requests it makes only after loading or code it downloads later. | 实际运行行为。TapeVerdict 从不运行网站代码，也不会在浏览器中打开网站，因此无法看到网站运行时的行为，例如加载后才发出的请求或之后下载的代码。 | |
| `how.not.media` |  | Images and media. Only HTML, JavaScript, CSS, JSON and SVG files are read. Other files are listed but not inspected. | 图片和媒体。只读取 HTML、JavaScript、CSS、JSON 和 SVG 文件，其他文件只列出而不检查。 | |
| `how.not.unknown` |  | Unknown kinds of attack. The checks look for the nine known signs above. A new or well-hidden trick may not match any of them. | 未知类型的攻击。这些检查只查找上面列出的九种已知迹象，新的或隐藏得很好的手法可能不会被发现。 | |
| `how.not.wallet` |  | Your wallet or accounts. TapeVerdict has no wallet connection, payments or user accounts, and it never asks you to sign anything. | 您的钱包或账户。TapeVerdict 不连接钱包、不涉及支付、没有用户账户，也从不要求您签名。 | |
| `how.not.guarantee` |  | No guarantee. A green result means no known danger signs were found in the files that could be checked. It does not mean a site is guaranteed to be harmless. | 不作保证。绿色结果表示在可检查的文件中未发现已知的危险迹象，并不代表该网站一定无害。 | |
| `how.hand.title` |  | Hand review and mistakes | 人工复核与错误报告 | |
| `how.hand.text` |  | A person can review a site and set its result by hand, with a note. The report then says “Reviewed by hand” and shows the note. A hand review only applies to the files that were reviewed: when the site's files change, the review is cleared and the site is checked again. | 工作人员可以复核网站并手动设定结果，同时附上说明。报告中会显示“人工复核”及其说明。人工复核只适用于复核时的文件：网站文件发生变化后，该复核会被清除，网站会被重新检查。 | |
| `how.hand.report` |  | If you think a result is wrong, report a mistake. | 如果您认为某个结果有误，请报告错误。 | |
| `how.R1.title` | Check R1 title | Asks for a secret recovery phrase or private key | 要求输入助记词或私钥 | |
| `how.R1.detects` | Check R1: what it detects | Input boxes, labels or placeholder text that ask for a “seed phrase”, “recovery phrase”, “secret phrase”, “mnemonic”, “private key”, “12 words” or “24 words” (also 助记词 and 私钥). A grid of 12 or 24 small input boxes is a strong clue. | 要求填写“种子短语”“恢复短语”“秘密短语”“助记词”“私钥”“12 个单词”或“24 个单词”的输入框、标签或提示文字。由 12 或 24 个小输入框组成的网格是一个强烈信号。 | |
| `how.R1.matters` | Check R1: why it matters | These secret words or key control the wallet. Anyone who has them can take everything in it. No honest site needs this. | 这些秘密单词或私钥控制着钱包。任何拿到它们的人都能转走钱包里的全部资产。任何正规网站都不需要这些信息。 | |
| `how.R1.honest` | Check R1: honest uses | Almost never. A wallet tool that creates a new wallet may display words, but it should not ask you to type existing ones. | 几乎不会。创建新钱包的工具可能会显示单词，但不应要求您输入已有的单词。 | |
| `how.R2.title` | Check R2 title | Scrambled code that also uses the wallet | 使用钱包的混淆代码 | |
| `how.R2.detects` | Check R2: what it detects | A file that is deliberately made unreadable (the signs listed under Y5) and that also talks to the wallet in the same file, for example window.ethereum, eth_requestAccounts, eth_sendTransaction, signing calls or a wallet library. | 一个被刻意处理成难以阅读的文件（即 Y5 中列出的迹象），并且同一文件还会调用钱包，例如 window.ethereum、eth_requestAccounts、eth_sendTransaction、签名调用或钱包库。 | |
| `how.R2.matters` | Check R2: why it matters | Hiding the code that handles your wallet stops anyone checking what it really does. That is a strong warning. | 把处理钱包的代码隐藏起来，会让任何人都无法核实它真正在做什么，这是一个强烈的警告信号。 | |
| `how.R2.honest` | Check R2: honest uses | Rare. Normal compressed (minified) code is not scrambled code and does not trigger this check. | 很少见。正常的压缩（minified）代码不属于混淆代码，不会触发此检查。 | |
| `how.R3.title` | Check R3 title | Changes what you copy or paste | 修改复制或粘贴的内容 | |
| `how.R3.detects` | Check R3: what it detects | Code that listens for copy, cut or paste and then writes different text to the clipboard, especially near a pattern that matches wallet addresses (0x followed by 40 characters). | 监听复制、剪切或粘贴操作，然后向剪贴板写入不同文字的代码，尤其是在匹配钱包地址格式（0x 后跟 40 个字符）的代码附近。 | |
| `how.R3.matters` | Check R3: why it matters | Attackers use this to swap a wallet address you copied for their own, so a payment goes to them. | 攻击者会用这种方法把您复制的钱包地址替换成他们自己的地址，让款项转到他们手中。 | |
| `how.R3.honest` | Check R3: honest uses | A “copy” button that copies exactly what is shown is fine. Only code that changes the content during copy or paste is flagged. | 只复制所显示内容的“复制”按钮没有问题。只有在复制或粘贴时修改内容的代码才会被标记。 | |
| `how.Y1.title` | Check Y1 title | Asks to spend unlimited tokens or all NFTs | 请求无限额度代币或全部 NFT 的授权 | |
| `how.Y1.detects` | Check Y1: what it detects | Approval requests using the largest possible number (MaxUint256, 2**256-1 or a long run of f characters), setApprovalForAll set to true, increaseAllowance with a maximum value, and Permit or Permit2 signing requests. | 使用最大可能数值（MaxUint256、2**256-1 或一长串 f 字符）的授权请求、设为 true 的 setApprovalForAll、使用最大值的 increaseAllowance，以及 Permit 或 Permit2 签名请求。 | |
| `how.Y1.matters` | Check Y1: why it matters | Once granted, the site (or whoever controls it) can move an unlimited amount of your tokens, or all of your NFTs, at any time. | 一旦授权，该网站（或控制它的人）就可以随时转走无限数量的代币或您的全部 NFT。 | |
| `how.Y1.honest` | Check Y1: honest uses | Many trading and marketplace sites do this for convenience, so it is a caution sign, not a danger sign. | 许多交易和 NFT 市场网站为了方便会这样做，因此这是警示迹象，而不是危险迹象。 | |
| `how.Y2.title` | Check Y2 title | Asks the wallet to sign raw, unreadable data | 请求钱包签署无法读懂的原始数据 | |
| `how.Y2.detects` | Check Y2: what it detects | Use of the eth_sign wallet method. | 使用钱包方法 eth_sign。 | |
| `how.Y2.matters` | Check Y2: why it matters | You cannot read what you are signing. A signature on unknown data can be misused, for example to approve a transfer. | 您无法读懂所签署的内容。对未知数据的签名可能被滥用，例如用来批准转账。 | |
| `how.Y2.honest` | Check Y2: honest uses | Rare in modern sites. Readable message signing, such as signing in with your wallet, is normal and does not trigger this check. | 在现代网站中很少见。可读的消息签名（例如用钱包登录）是正常的，不会触发此检查。 | |
| `how.Y3.title` | Check Y3 title | Connects to servers outside TapeOut | 连接 TapeOut 之外的服务器 | |
| `how.Y3.detects` | Check Y3: what it detects | Outside web addresses (http://, https:// or starting with //) used to load scripts, styles, images, frames or data, or as the target of a form; url() and @import in CSS; and meta refresh tags. | 用于加载脚本、样式、图片、框架或数据，或作为表单提交目标的外部网址（http://、https:// 或以 // 开头）；CSS 中的 url() 和 @import；以及 meta refresh 标签。 | |
| `how.Y3.matters` | Check Y3: why it matters | Those servers are not on TapeOut and can change what they send at any time, so the site you see may not be the site that was checked. | 这些服务器不在 TapeOut 上，随时可能改变发送的内容，因此您看到的网站未必就是被检查过的那个网站。 | |
| `how.Y3.honest` | Check Y3: honest uses | Price feeds, fonts and analytics. This is common, so it is a caution sign. | 价格数据、字体和统计分析。这种情况很常见，因此属于警示迹象。 | |
| `how.Y3.notCounted` | Check Y3: what is not counted | Ordinary links that you choose to click, and connections to public chain nodes used to read the blockchain. | 您主动点击的普通链接，以及用于读取区块链的公共链节点连接。 | |
| `how.Y4.title` | Check Y4 title | Opens live socket connections to outside servers | 与外部服务器建立实时连接 | |
| `how.Y4.detects` | Check Y4: what it detects | new WebSocket(, addresses starting with ws:// or wss://, and RTCPeerConnection. | new WebSocket(、以 ws:// 或 wss:// 开头的地址，以及 RTCPeerConnection。 | |
| `how.Y4.matters` | Check Y4: why it matters | The site keeps a two-way connection open to an outside server. The TapeOut gateway cannot block this kind of connection. | 网站会与外部服务器保持双向连接。TapeOut 网关无法拦截这类连接。 | |
| `how.Y4.honest` | Check Y4: honest uses | Live games, chat and live prices. | 实时游戏、聊天和实时价格。 | |
| `how.Y5.title` | Check Y5 title | Scrambled code with no wallet use | 不使用钱包的混淆代码 | |
| `how.Y5.detects` | Check Y5: what it detects | eval(, new Function(, code built from encoded strings and then run, long chains of String.fromCharCode, very long encoded text blocks, and variable names in the style _0x1a2b. | eval(、new Function(、由编码字符串构建后再执行的代码、长串的 String.fromCharCode、非常长的编码文本块，以及 _0x1a2b 这类风格的变量名。 | |
| `how.Y5.matters` | Check Y5: why it matters | It is not proof of harm, but it stops anyone checking what the code does. | 这并不能证明有害，但会让任何人都无法核实代码的实际作用。 | |
| `how.Y5.honest` | Check Y5: honest uses / not counted | Normal compressed (minified) code is not counted, and short variable names alone are not a clue. | 正常的压缩（minified）代码不计入，仅有简短的变量名也不算线索。 | |
| `how.Y6.title` | Check Y6 title | Hidden frames or forced redirects | 隐藏框架或强制跳转 | |
| `how.Y6.detects` | Check Y6: what it detects | Frames with zero size, a hidden style or placed off-screen; meta refresh tags; and code that changes the page address or opens a new window as soon as the page loads. | 尺寸为零、样式隐藏或被放在屏幕外的框架；meta refresh 标签；以及页面一加载就更改页面地址或打开新窗口的代码。 | |
| `how.Y6.matters` | Check Y6: why it matters | The site may load another page invisibly, or send you somewhere else without a click. | 网站可能在您看不见的情况下加载另一个页面，或在您未点击的情况下把您带到别处。 | |
| `how.Y6.honest` | Check Y6: honest uses | Some login and embed features. | 某些登录和嵌入功能。 | |

## Report a mistake (/report-mistake)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `mistake.meta` |  | Report a mistake | 报告错误 | |
| `mistake.title` |  | Report a mistake | 报告错误 | |
| `mistake.intro` |  | If you think a TapeVerdict result is wrong, tell us. Each report is read by a person, who may review the site by hand. | 如果您认为 TapeVerdict 的结果有误，请告诉我们。每份报告都会由工作人员阅读，并可能对网站进行人工复核。 | |
| `mistake.privacy` |  | We store only what you type here, with the date. We do not store your IP address. Contact details are optional: leave them empty if you do not want a reply. | 我们只保存您在此填写的内容和提交日期，不保存您的 IP 地址。联系方式为选填：如果不需要回复，请留空。 | |
| `mistake.site` |  | TapeOut site address | TapeOut 网站地址 | |
| `mistake.message` |  | What is wrong? | 哪里有误？ | |
| `mistake.messageHint` |  | Describe the mistake ({min}–{max} characters). Please do not include private keys or recovery phrases. | 请描述错误（{min}–{max} 个字符）。请勿填写私钥或助记词。 | |
| `mistake.contact` |  | Contact (optional) | 联系方式（选填） | |
| `mistake.contactHint` |  | For example an email address or handle, if you would like a reply. Up to {max} characters. | 如需回复，可填写电子邮箱或用户名等，最多 {max} 个字符。 | |
| `mistake.submit` |  | Send report | 提交报告 | |
| `mistake.sending` |  | Sending… | 正在提交… | |
| `mistake.sent.title` |  | Thank you. Your report was received. | 谢谢，您的报告已收到。 | |
| `mistake.sent.text` |  | A person will read it. The site's report page will say “Reviewed by hand” if its result is changed. | 工作人员会阅读这份报告。如果网站结果被修改，其报告页面会显示“人工复核”。 | |
| `mistake.another` |  | Report another mistake | 报告其他错误 | |
| `mistake.error.title` |  | The report was not sent | 报告未能提交 | |
| `mistake.error.site_required` |  | Enter the site address. | 请输入网站地址。 | |
| `mistake.error.site_invalid` |  | That is not a valid TapeOut site address. Use a name such as 1.2.344.tape. | 这不是有效的 TapeOut 网站地址。请使用 1.2.344.tape 这样的名称。 | |
| `mistake.error.site_unknown` |  | TapeVerdict has no record of that site. | TapeVerdict 没有该网站的记录。 | |
| `mistake.error.message_short` |  | Please describe the mistake in at least {min} characters. | 请至少用 {min} 个字符描述错误。 | |
| `mistake.error.message_long` |  | Please keep the description under {max} characters. | 描述请不要超过 {max} 个字符。 | |
| `mistake.error.contact_long` |  | Please keep the contact under {max} characters. | 联系方式请不要超过 {max} 个字符。 | |
| `mistake.error.too_large` |  | The report is too large. | 报告内容过大。 | |
| `mistake.error.bad_request` |  | The report could not be read. Please use the form on this page. | 无法读取报告，请使用本页面的表单提交。 | |
| `mistake.error.rate_limited` |  | Too many reports from your connection. Please wait {minutes} minutes and try again. | 您的网络提交的报告过多，请等待 {minutes} 分钟后再试。 | |
| `mistake.error.unavailable` |  | Reports cannot be saved right now. Please try again later. | 暂时无法保存报告，请稍后再试。 | |
| `mistake.fromReport` |  | Report a mistake about this site | 报告此网站的错误 | |

## Developers (/developers)

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `dev.meta` |  | Public links for app builders | 面向应用开发者的公开接口 | |
| `dev.title` |  | Public links for app builders | 面向应用开发者的公开接口 | |
| `dev.intro` |  | Three read-only links let other TapeOut apps show TapeVerdict results. They need no key. Nothing can be changed through them. Paths are relative to this TapeVerdict server. | 三个只读接口可让其他 TapeOut 应用展示 TapeVerdict 的结果。无需密钥，也无法通过它们修改任何内容。路径相对于本 TapeVerdict 服务器。 | |
| `dev.links.title` |  | The three links | 三个接口 | |
| `dev.col.link` |  | Link | 接口 | |
| `dev.col.returns` |  | Returns | 返回内容 | |
| `dev.links.list` |  | Every known site with its current result, page by page (JSON). | 所有已知网站及其当前结果，分页返回（JSON）。 | |
| `dev.links.report` |  | One site's full report: result, findings, facts and how complete the check was (JSON). | 单个网站的完整报告：结果、检查结果、基本信息和检查完整度（JSON）。 | |
| `dev.links.badge` |  | A small SVG badge showing the site's current result. | 显示网站当前结果的小型 SVG 徽章。 | |
| `dev.links.address` |  | {address} is a site name such as 1.2.344.tape. Other forms (1.2.344, gateway hosts such as 1-2-344.tapekit.org) are accepted; responses always use the canonical name. Encode # as %23. | {address} 是网站名称，例如 1.2.344.tape。也接受其他形式（1.2.344、网关主机名如 1-2-344.tapekit.org），返回结果始终使用标准名称。# 需编码为 %23。 | |
| `dev.results.title` |  | What the results mean | 结果的含义 | |
| `dev.col.rating` | Field name; keep | rating | rating | |
| `dev.col.meaning` |  | Meaning | 含义 | |
| `dev.notChecked` |  | Not yet checked. The site was found on-chain but has no result. checked is false. | 尚未检查。此网站已在链上被发现，但还没有结果。checked 为 false。 | |
| `dev.rule.green` |  | GREEN is not a guarantee. It means every supported file was checked and no known danger sign was found. Show it as “No danger signs found”. | GREEN 不是保证。它表示所有支持的文件都已检查，且未发现已知的危险迹象。请显示为“未发现危险迹象”。 | |
| `dev.rule.grey` |  | GREY means checking could not finish (the site is not active, files are missing, too large or failed TapeOut's integrity check). Treat it as unknown, never as green. | GREY 表示检查未能完成（网站未激活，或文件缺失、过大、未通过 TapeOut 完整性校验）。请视为未知，切勿视为绿色。 | |
| `dev.rule.notChecked` |  | NOT_CHECKED sites must not be counted in any colour. Use checked or rating. | NOT_CHECKED 的网站不能计入任何颜色。请使用 checked 或 rating 字段判断。 | |
| `dev.rule.files` |  | facts.files.mediaSkipped counts files declared as images, audio, video or fonts. Files declared as application/octet-stream carry no type information: their verified content decides. otherBinarySkipped counts those identified as a known binary format; notInspected counts WebAssembly, archives and compressed files that no inspected code was found to use. Readable text the checks cannot inspect, unrecognised content, and payloads the site's code does use are not inspected and make the inspection incomplete. notInspected.obsolete (newer reports only) counts files of obsolete releases the site no longer uses. Older reports give null for the breakdown. | facts.files.mediaSkipped 统计声明为图片、音频、视频或字体的文件。声明为 application/octet-stream 的文件没有类型信息，由经过验证的内容决定：otherBinarySkipped 统计被识别为已知二进制格式的文件；notInspected 统计未发现已检查代码使用的 WebAssembly、压缩包和压缩文件。检查无法读取的文本、无法识别的内容，以及网站代码确实会使用的载荷，都不会被检查，并会使检查不完整。notInspected.obsolete（仅较新的报告提供）统计网站已不再使用的旧版本文件。较早的报告中这些细分字段为 null。 | |
| `dev.rule.facts` |  | Facts (usesWallet, fullyOnChain) are YES, NO or UNKNOWN. UNKNOWN means it could not be established; do not show it as NO. fullyOnChain is only ever YES with TapeOut gateway evidence, which is not available today. | 基本信息（usesWallet、fullyOnChain）的值为 YES、NO 或 UNKNOWN。UNKNOWN 表示无法确定，切勿显示为 NO。只有在具备 TapeOut 网关证据时 fullyOnChain 才会是 YES，而目前还没有这类证据。 | |
| `dev.rule.inspection` |  | inspection.status is COMPLETE, INCOMPLETE (with the problems listed) or NOT_CHECKED. | inspection.status 的值为 COMPLETE、INCOMPLETE（并列出问题）或 NOT_CHECKED。 | |
| `dev.rule.wallet` |  | usesWallet: YES: the site's own code accesses a wallet account or requests an authorised wallet action (such as connecting accounts, sending a transaction, signing, or switching or adding a network). NO: the inspection was complete, with no wallet-use evidence and no unresolved wallet actions. UNKNOWN: the inspection was incomplete, or wallet actions were found whose ownership (the site's own code or a bundled library) could not be established, and no wallet use was proven. Wallet capability alone does not establish wallet use. It can include wallet SDK imports, provider references, and read-only provider access such as eth_chainId or eth_call. Capability evidence is listed as stored; it is not a separate inventory of read-only calls. capability lists that evidence (an SDK, a provider reference, read-only provider access); unresolved lists wallet actions whose ownership could not be established. definitions repeats these meanings in every report. Older reports give empty lists. | usesWallet：YES（是）：网站自身的代码会访问钱包账户，或请求经授权的钱包操作（例如连接账户、发送交易、签名，或切换、添加网络）。NO（否）：检查已完成，没有使用钱包的证据，也没有无法确定归属的钱包操作。UNKNOWN（未知）：检查未完成，或发现了无法确定归属（网站自身代码还是打包的库）的钱包操作，且未能证明使用钱包。仅有钱包相关能力并不能证明使用了钱包。这类能力可能包括钱包 SDK 的导入、钱包接口的引用，以及只读的钱包接口访问（例如 eth_chainId 或 eth_call）。钱包相关能力的证据按存储内容列出，并不是单独的只读调用清单。capability 列出这类证据（SDK、钱包接口引用、只读的钱包接口访问）；unresolved 列出无法确定归属的钱包操作。每份报告的 definitions 字段都会重复这些含义。较早的报告中这两个列表为空。 | |
| `dev.rule.graph` |  | payloadGraph says whether every compressed or embedded application payload was accounted for (COMPLETE, PARTIAL or NOT_RUN, with reasons). COMPLETE does not mean the code passed the checks: decompressing content is not inspecting it. It is null for older reports. | payloadGraph 表示每个压缩或嵌入的应用载荷是否都已找到出处（COMPLETE、PARTIAL 或 NOT_RUN，并附原因）。COMPLETE 并不表示代码通过了检查：解压内容不等于检查内容。较早的报告中该字段为 null。 | |
| `dev.rule.derived` |  | derivedContent lists decompressed or embedded units that the nine checks inspected (at most 50, with unitCount and truncated). A finding with source "derived" was found in such a unit: file is still the original verified file, and derived.logicalPath, line and column locate it inside the decompressed content. Only units whose inspection.complete is true were fully inspected. | derivedContent 列出经九项检查的解压或嵌入单元（最多 50 个，并给出 unitCount 和 truncated）。source 为 "derived" 的结果来自这样的单元：file 仍是原始的已验证文件，derived.logicalPath、line 和 column 指出其在解压内容中的位置。只有 inspection.complete 为 true 的单元才经过了完整检查。 | |
| `dev.rule.integrity` |  | derivedContent.integrity says whether the derived details reproduce exactly what the rating counted. VERIFIED: all of them do. PARTIAL or UNVERIFIED: details that did not reproduce are left out and counted (unitsOmitted, findingsOmitted); a RED finding whose own record still verifies stays listed with derived.unitListed false; redCounted, redShown and redDetailsSuppressed account for every RED finding the rating counted. UNAVAILABLE: the report has no integrity record (older report), so no derived detail is listed until the site is inspected again; redCounted is then null (unknown), never 0. NONE: no derived content was counted. The rating never depends on this field. | derivedContent.integrity 表示派生内容的详情是否与评级计入的内容完全一致。VERIFIED：全部一致。PARTIAL 或 UNVERIFIED：不一致的详情不会列出，并计入 unitsOmitted、findingsOmitted；自身记录仍可核实的红色结果会继续列出，且 derived.unitListed 为 false；redCounted、redShown 和 redDetailsSuppressed 说明评级计入的每一条红色结果的去向。UNAVAILABLE：报告没有完整性记录（较早的报告），在网站重新检查之前不会列出任何派生详情；此时 redCounted 为 null（未知），绝不是 0。NONE：没有计入任何派生内容。评级从不依赖此字段。 | |
| `dev.rule.hashes` |  | originalFile.onChainFingerprint is the original file's fingerprint, verified against TapeOut. derivedSha256 identifies the decompressed bytes only and is not an on-chain fingerprint; for a TapePack entry, integrity comes from the verified outer container (verificationBasis entry-of-verified-container). | originalFile.onChainFingerprint 是原始文件的指纹，已与 TapeOut 核对。derivedSha256 仅用于标识解压后的字节，不是链上指纹；对于 TapePack 条目，其完整性来自已验证的外层容器（verificationBasis 为 entry-of-verified-container）。 | |
| `dev.report.illustrative` |  | This example is illustrative: the site is a placeholder, not a real report. | 此示例仅作说明：其中的网站是占位示例，并非真实报告。 | |
| `dev.rule.override` |  | rating.reviewedByHand is true when a reviewer set the result; rating.override then holds the colour and note, and rating.automatic the automatic result. | 当复核人员设定了结果时，rating.reviewedByHand 为 true；此时 rating.override 包含颜色和说明，rating.automatic 为自动检查的结果。 | |
| `dev.list.title` |  | Site list | 网站列表 | |
| `dev.list.perPage` |  | perPage: 1 to 200, default 50. page starts at 1. Use totalPages to know when to stop. | perPage：1 到 200，默认 50。page 从 1 开始。请根据 totalPages 判断何时停止。 | |
| `dev.list.filters` |  | Optional filters: rating (GREEN, YELLOW, RED, GREY, NOT_CHECKED) and chain (for example 196). | 可选筛选：rating（GREEN、YELLOW、RED、GREY、NOT_CHECKED）和 chain（例如 196）。 | |
| `dev.list.total` |  | total counts sites matching the filters; counts covers all known sites. | total 为符合筛选条件的网站数量；counts 涵盖所有已知网站。 | |
| `dev.list.order` |  | The order is stable (by chain, then in the order sites were found). Unknown parameter values return 400. | 排序是固定的（先按链，再按网站被发现的顺序）。未知的参数值会返回 400。 | |
| `dev.report.title` |  | One site's report | 单个网站报告 | |
| `dev.report.errors` |  | Unknown sites return 404 and invalid addresses return 400, both with the same error shape: | 未知网站返回 404，无效地址返回 400，两者使用相同的错误格式： | |
| `dev.report.untrusted` |  | Names, file paths and evidence come from the sites themselves. Treat them as untrusted text and never insert them as HTML. | 名称、文件路径和证据来自网站本身。请将其视为不可信文本，切勿作为 HTML 插入页面。 | |
| `dev.badge.title` |  | Badge | 徽章 | |
| `dev.badge.text` |  | GET /api/v1/badge/1.2.344.tape.svg returns image/svg+xml. Unknown sites return a 404 “Unknown site” badge. | GET /api/v1/badge/1.2.344.tape.svg 返回 image/svg+xml。未知网站返回 404 的“Unknown site”徽章。 | |
| `dev.badge.owners` |  | Site owners can copy a ready snippet from the badge page. | 网站所有者可以在徽章页面复制现成的代码。 | |
| `dev.limits.title` |  | Request limits | 请求限制 | |
| `dev.limits.text` |  | Each caller may make {perClient} requests per {window} seconds across the three links, and the server accepts at most {global} public requests per {window} seconds in total. Over the limit, the answer is 429 with Retry-After (seconds). Every response carries RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset. | 每个调用方在 {window} 秒内对三个接口合计最多可请求 {perClient} 次，服务器每 {window} 秒总共最多接受 {global} 次公开请求。超出限制时返回 429，并附带 Retry-After（秒）。每个响应都包含 RateLimit-Limit、RateLimit-Remaining 和 RateLimit-Reset。 | |
| `dev.limits.badge` |  | The badge returns a “Try again later” SVG with status 429. | 徽章在状态 429 时返回“Try again later”的 SVG。 | |
| `dev.updates.title` |  | How often results change | 结果多久更新一次 | |
| `dev.updates.scans` |  | Results change only when TapeVerdict scans again. Scans are designed to run every 6 hours; use lastChecked to see how recent a result is. | 只有 TapeVerdict 再次扫描时结果才会改变。扫描设计为每 6 小时运行一次；可通过 lastChecked 查看结果的时效。 | |
| `dev.updates.cache` |  | Responses may be cached: JSON for up to {json} seconds and badges for up to {badge} minutes. Polling more often than every few minutes gains nothing. | 响应可能被缓存：JSON 最多 {json} 秒，徽章最多 {badge} 分钟。比每几分钟更频繁地轮询没有意义。 | |
| `dev.updates.cors` |  | All links allow cross-origin requests (Access-Control-Allow-Origin: *), so a web page can call them directly. | 所有接口都允许跨域请求（Access-Control-Allow-Origin: *），网页可以直接调用。 | |
| `dev.updates.stable` |  | Version 1 fields will not be renamed or removed. New fields may be added; ignore fields you do not know. | 版本 1 的字段不会被重命名或删除。可能会新增字段，请忽略不认识的字段。 | |
| `dev.updates.english` |  | Responses are always in English, whatever language this website is shown in. | 无论本网站以何种语言显示，接口响应始终为英文。 | |
| `dev.demo` |  | See a test page that uses only the public link | 查看仅使用公开接口的测试页面 | |

## Other

| Key | Context | English | Chinese draft | Review |
| --- | --- | --- | --- | --- |
| `wallet.meaning.title` |  | What the wallet answer means | 钱包结论的含义 | |
| `wallet.meaning.YES` | Shared wording: report page, API facts.usesWallet.definitions and developer page | YES: the site's own code accesses a wallet account or requests an authorised wallet action (such as connecting accounts, sending a transaction, signing, or switching or adding a network). | YES（是）：网站自身的代码会访问钱包账户，或请求经授权的钱包操作（例如连接账户、发送交易、签名，或切换、添加网络）。 | |
| `wallet.meaning.NO` | Shared wording: report page, API facts.usesWallet.definitions and developer page | NO: the inspection was complete, with no wallet-use evidence and no unresolved wallet actions. | NO（否）：检查已完成，没有使用钱包的证据，也没有无法确定归属的钱包操作。 | |
| `wallet.meaning.UNKNOWN` | Shared wording: report page, API facts.usesWallet.definitions and developer page | UNKNOWN: the inspection was incomplete, or wallet actions were found whose ownership (the site's own code or a bundled library) could not be established, and no wallet use was proven. | UNKNOWN（未知）：检查未完成，或发现了无法确定归属（网站自身代码还是打包的库）的钱包操作，且未能证明使用钱包。 | |
| `wallet.meaning.capability` | Shared wording: report page, API facts.usesWallet.definitions and developer page | Wallet capability alone does not establish wallet use. It can include wallet SDK imports, provider references, and read-only provider access such as eth_chainId or eth_call. Capability evidence is listed as stored; it is not a separate inventory of read-only calls. | 仅有钱包相关能力并不能证明使用了钱包。这类能力可能包括钱包 SDK 的导入、钱包接口的引用，以及只读的钱包接口访问（例如 eth_chainId 或 eth_call）。钱包相关能力的证据按存储内容列出，并不是单独的只读调用清单。 | |

Total: 541 texts plus 9 report sentences.
