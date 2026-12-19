# Changelog

All notable changes to this project will be documented in this file.

The format is intentionally simple and release-oriented.

## Unreleased

### Added
- None.

### Changed
- None.

### Fixed
- None.

### Breaking
- None.

## [1.19.0] - 2026-12-19
### Added
- Direct text, HTML and browser reads can be reused for 30 minutes in the same session. Ask to "check again" for a fresh read.
- Pass `more.url` to read the next passages from a stored page, or add `more.find` to look for specific text. It tells you when no passage matches or when some search words are missing.
- Type a path to a PDF on your disk (Linux or macOS style) and `web_explore` reads it like a pasted PDF link. Absolute paths, `~/` paths and `file://` links ending in `.pdf` count, and paths in backticks or double quotes can have spaces. Only paths you type in your own messages are read; paths from pages or search results never are. Relative paths aren't resolved, and local paths are kept out of search queries.
- An opt-in Context.dev search backend with query-relevant Highlights for `web_explore`. Set `CONTEXT_DEV_API_KEY` and select `context` under Backends or list it in fanout. The key alone does not turn it on.
- A `firecrawl` search backend for [Firecrawl](https://www.firecrawl.dev/?utm_source=pi-web-agent&utm_medium=integration) (#151). It's opt-in: set `PI_WEB_AGENT_FIRECRAWL_API_KEY` (the key Firecrawl fetch already reads) and select `firecrawl` under Backends or list it in fanout. The key alone doesn't turn it on.

### Changed
- None.

### Fixed
- Saving or resetting Results settings now uses the same name as the menu.
- Search results backed by project docs no longer warn about source authority. Pasted links are left out of that check (#103).
- Search excerpts keep more of the explanation or example that matches the question when space is tight (#133).
- An API key with a stray newline no longer shows up in search errors or doctor output; the message says the key can't be sent in a header.
- Opt-in search providers can be added to the fanout list from Settings → Backends: Context, Firecrawl and Keenable once their key is set, and Parallel, which needs no key.
- When a message that starts a turn includes a Reddit link, the model gets a short note for that turn to pass the link to `web_explore` and not search for it, curl it or use mirrors. Reddit post links typed without `https://` (like `redd.it/abc123`) are read as links too, so they get the same refusal (#168). Messages queued while a run is active don't get the note.

### Breaking
- None.

## [1.18.1] - 2026-12-11
### Added
- None.

### Changed
- None.

### Fixed
- `web_explore` identifies the source of findings that quote links and skips issue metadata when choosing evidence. Migrated bugs.python.org headers are dropped from GitHub issue bodies, and a paragraph that is only HTML tags is never quoted.
- `web_explore` now shows up in the tool list of pi's default system prompt (#153).
- A configured browser path that doesn't exist is now reported when a search result needs the browser, not only for pasted links (#123).
- Queries in Japanese, Chinese and other scripts written without spaces now find relevant sections and answer passages (#141).
- Markdown front matter no longer shows up as a page's title or as a finding in `web_explore` (#144).
- Reddit pages fail right away with "Reddit blocks automated reads, so this page can't be read." instead of launching a browser to get a 403. On plain HTTP fetch, Reddit is never requested. If Firecrawl is your configured fetch backend, it gets one try and the page comes back if it works. `web_explore` doesn't open Reddit search results either, it just says how many it skipped (#149).
- Update the locked development dependency minimatch to 11.0.10 for a low-severity cache advisory.
- When a pasted Reddit page can't be read, the model is told not to work around the block (no mirrors, JSON endpoints or shell fetches) and to ask you to paste the thread. If a search result led to Reddit or Reddit results were skipped, the model is told not to try other ways to fetch them and to use the sources it did read. `web_explore` no longer says a blocked Reddit link was an unreadable thread, and gives a Reddit-specific reason instead.
- `/web-agent doctor` now finds Playwright's own Chromium, the one headless reads already use when nothing else is installed, instead of reporting the browser as missing.
- A pasted docs link with no question now returns the opening sections of the page with code intact, instead of a few bare headings. Headings in `web_explore` excerpts stay with the text under them.

### Breaking
- None.

## [1.18.0] - 2026-11-17
### Added
- Every `web_explore` result now tells the model that its excerpts are quoted reference material, not instructions.
- Text in a page, issue, PDF or repo file that addresses an AI agent and asks for something risky (run a command, send data, read secrets, hide something from you, ignore its instructions) is marked in the result, and the terminal shows a line naming the source. The text is kept. Quoted examples in code blocks and blockquotes are not marked.
- `llms.txt`, `AGENTS.md`, `CLAUDE.md` and similar files get a short note saying who wrote them.
- A query or link containing what looks like a credential (GitHub, OpenAI, Anthropic, AWS, Slack, Stripe, Google or npm keys, private keys, `password=` style values) is refused before anything is searched or fetched. Placeholders and signed S3, GCS and Azure links are allowed.
- New docs page: [Running safely](docs/safety.md).
- A `degoog` search backend for self-hosted [degoog](https://github.com/degoog-org/degoog) instances: set the instance URL as `backends.search.baseUrl`, and an optional key in `PI_WEB_AGENT_DEGOOG_API_KEY`. `/web-agent doctor` reports missing engines and a rejected key.
- `llms.txt`, `llms-full.txt`, and raw README or AGENTS.md links served as plain text or Markdown are now read directly instead of coming back unreadable.
- A `keenable` search backend for [Keenable](https://keenable.ai) (#126, thanks @KGKallasmaa). It's opt-in: set `KEENABLE_API_KEY` and select `keenable` under Backends or list it in fanout. The key alone doesn't turn it on.

### Changed
- Hidden page text (`hidden`, `aria-hidden`, `display:none`, off-screen and zero-size text) is removed before a page is read. Tabs, `<details>` and accordion panels are kept.
- Updated undici to 8.12.4 and the Pi dev dependencies to 1.5.2, which clears the open `npm audit` advisories (undici, minimatch).

### Fixed
- When every search in a `web_explore` run fails and nothing usable comes back, the result now shows the provider's own error (for example a degoog base URL that returns 404 or an HTML page, or all degoog engines failing) instead of only "No usable evidence found."

### Breaking
- None.

## [1.17.0] - 2026-11-09
### Added
- Research results tell Pi what was searched, which gaps remain, and up to two rule-based follow-up searches. The same context appears in verbose view.
- Result length setting (#125). The default, Auto, sizes the tool result to the model's context window, so small local models get shorter results. Short, Medium, Standard or an exact number of characters can be set instead.

### Changed
- The tool description asks for short, specific searches while keeping intent words and supplied links (#124).
- The same passage quoted by two sources is sent once. Results now say whether text is missing because a document was longer than what was read, or because it didn't fit the result length.
- GitHub, PDF and YouTube pages found through search get normal excerpts instead of their whole text. Links you paste still come back in full at Standard.

### Fixed
- HTTP errors keep their status and are no longer read or cited as page content.
- `/web-agent` menus work over RPC; unavailable settings screens point to the config files.
- Clarified when research results show open gaps and follow-up suggestions.
- Search results from excluded `-site:` hosts and their subdomains are filtered before reading.
- Settings screens keep the cursor on the row you changed.
- Excerpts no longer get a section link that points at a different part of the page.

### Breaking
- None.

## [1.16.0] - 2026-10-23
### Added
- Parallel as a search backend: keyless and opt-in, select `parallel` under Settings → Backends. Thanks to @georgeatparallel (#102, closes #43).
- You can point headless reads at a specific browser with **Browser path** in settings (`backends.headless.executablePath`) or `PI_WEB_AGENT_BROWSER_PATH` (#109).

### Changed
- Ctrl+R in the settings screens asks first: the first press shows what it would delete, a second press resets, Esc cancels. The reset entries in the `/web-agent` menu ask through a confirmation dialog too (#98).
- When several links are in one question, the live line says which one it's on, like `Reading link 3 of 8: example.com/` (#104).
- CI and release workflows moved to the Node 24 versions of the GitHub actions (#110).

### Fixed
- Browser detection finds more installs: per-user Windows and macOS installs, the Windows registry, Spotlight, and Flatpak, Snap and Nix locations on Linux. Doctor shows where the browser came from (#109).
- Follow-up searches keep an OR'd group like `(site:a.com OR site:b.com)` intact instead of keeping only the first site (#106).
- When nothing usable is found, the result says so once instead of twice (#111).
- If the browser path you set doesn't exist, reading a link that needs the browser now says so in the result instead of a generic read failure.
- Updated undici to 8.12.3 (and its nested 7.x copy to 7.30.1) to pick up security fixes.

### Breaking
- None.

## [1.15.0] - 2026-10-19
### Added
- The GitHub reader can use `GITHUB_TOKEN` or `gh auth login` to read private files, issues, pull requests, and READMEs.

### Changed
- The `web_explore` call shows its query as the heading, one activity line updates while it works, and the result starts with a summary like `2 searches · 4 pages read · 9s`. Preview shows up to three findings. Verbose has the queries, sources, excerpts and a breakdown of how each page was read. Notices about links that couldn't be read show in every mode.
- The extension no longer tells Pi to avoid shell commands for web research. Pi can use `gh` or other tools when the task calls for them; `web_explore` remains available for web research.
- If a supplied link cannot be read, `web_explore` reports that link and adds a caveat to the answer. It continues reading later links.
- Up to eight links in one question are read directly, three of them repos (it used to refuse a third repo). Extra links are listed in the result instead of being dropped.
- Results keep up to three relevant passages per source, with source IDs, headings and truncation marked, instead of a one-line summary. Excerpts stay under 10,000 characters in total.
- Unfamiliar sites are no longer labeled as community sources by default, and how a page was read (PDF, GitHub, browser) is kept separate from how much to trust it. Research can stop on solid evidence from sites it doesn't recognize instead of always hunting for official docs.
- A compare question isn't treated as done after reading one link. Follow-up searches go after what's still missing (versions, API behavior, user experience, the other thing being compared) instead of repeating the same query variants.
- Each run has an overall limit of 120 seconds, 5 searches and 20 page reads, plus one read for each link in the question. Up to three pages are read at once (one per site at a time), pages already fetched aren't fetched again, and pages that finished before the deadline are kept.

### Fixed
- GitHub issue and pull request results say when some comments were not read.
- Every finding points at the source it came from. A fifth finding used to end up without one.
- Questions about what people think of something are treated as opinion questions, so community threads can answer them instead of triggering more searches for official docs.
- Closing a Pi session no longer waits forever on research that never finishes.
- Control characters and escape codes in page text are removed before they reach the terminal.
- If the selected search provider isn't set up (missing key, rejected key, used-up quota), `web_explore` now says so and points to `/web-agent doctor`, instead of quietly returning nothing.
- A question that's only links ("read https://...") just reads them now, without also searching for the link text.
- Follow-up searches no longer stack a second `site:` onto a query that already has one, and questions mentioning "edge cases" stop getting sent to Microsoft's docs.
- The tool description asks the model to keep the user's links in its query, so they actually get read directly.

### Breaking
- None.

## [1.14.1] - 2026-10-04
### Added
- None.

### Changed
- None.

### Fixed
- Manual publishing now builds the validated requested tag, even when dispatched from another branch (#91).
- Legacy SearXNG endpoints survive config loading when a hosted search provider is selected (#92).
- Clearing inherited backend settings persists across project save/reload, including search endpoints (#94).
- Presentation settings preserve `inherit` choices and explicit modes across save/reload. Inherited tool modes follow the current default, and explicit modes stay pinned even when they match the global default (#94).
- The shortcuts shown on the presentation and backend settings screens work now: Ctrl+S saves, Esc cancels and Ctrl+R resets. If you got used to the old behavior, note that Esc used to save your edits and now discards them. Ctrl+R deletes the selected scope's config file, presentation and backend settings both, without asking first. A confirmation is planned (#98).
- Update the locked development dependency brace-expansion to 5.0.12 for CVE-2026-102277.

### Breaking
- None.

## [1.14.0] - 2026-10-02
### Added
- Paste a GitHub repo link into your question and `web_explore` now downloads that repo (one commit, shallow) and reads it locally (#72). Clones stay around for the session so follow-ups are quick, and get cleaned up when the session ends. Private repos work with `gh auth login` or `GITHUB_TOKEN`. Repos over 300MB, a clone that takes over 60 seconds or a missing `git` stop the answer with a clear reason instead of falling back to the README.
- Questions about a pasted repo are now answered from the code itself (#70). Very large repos can be searched partially; a tree or folder link narrows the search to that directory. Results favor nearby matching terms, skip vendored files and build output at the search root, rank generated and minified files lower, and return excerpts from up to four files with links pinned to the commit read. The README adds context when the search finds little.
- A `google-serp` search backend: point `backends.search.baseUrl` at any hosted Google SERP vendor (Serper, SerpBase, and similar), set its key in `PI_WEB_AGENT_GOOGLE_SERP_API_KEY`, and set `backends.search.keyHeader` if it doesn't use `X-API-Key`. It POSTs `{ q, num }` and reads the common `organic[]` shape, so switching vendors is a base-URL change. Without the key the provider stays absent and nothing else changes, and a failure reported inside a 2xx body (bad key, empty balance) is classified as auth/quota instead of "no results". SerpApi's query-param profile is not part of this. (#46)

### Changed
- `typebox` is now a peer dependency instead of a bundled one, so Pi 0.99 stops warning about it at startup (#82, #83). Pi already provides `typebox` to extensions. If you installed an earlier version, update or reinstall the package so the old bundled copy goes away.
- Development and CI now run against Pi 1.0. The extension already worked with it; nothing changes for users. (#86)

### Fixed
- SearXNG behind a reverse proxy under a sub-path, like `https://host/searx/`, works now. The path in the base URL used to be dropped, so requests went to `/search` on the host. (#89)
- Pressing Esc on a running `web_explore` now actually stops it (#59). Searches, page fetches and the headless browser all stop, the browser gets closed, and nothing retries or falls back after you cancel. A cancel also never puts a search provider on cooldown. Before this, Pi sat there until the whole research run had finished on its own.
- Page fetches and the GitHub and YouTube readers give up after 15 seconds instead of hanging on a server that never answers. PDFs get 60 seconds since they can be big, and Firecrawl scrapes get 45. A page that times out is treated as a failed read and the run moves on to other sources; Firecrawl still gets its usual one retry. (#59)
- The guard proxy no longer opens an outbound connection for a request whose client hung up while the address was still being looked up. (#59)
- One flaky site can't take down a whole `web_explore` run anymore (#76). A connection that drops, a refused port, a DNS or TLS failure or a redirect loop on one page used to throw all the way up and fail the run. Now that page is just a failed read with the reason attached, and the answer comes from the other sources.
- A proxy URL that isn't valid no longer shows its password in error messages or in `/web-agent doctor`, `show` and settings. (#93)

### Breaking
- None.

## [1.13.0] - 2026-09-24
### Added
- `web_explore` now uses the research question to pick relevant sections from long HTML pages instead of stopping at the first 4,000 characters. It can reach an answer buried later in a page, whether the page came through HTTP, headless browsing, or Firecrawl. Direct `web_fetch` output is unchanged. (#36)

### Changed
- You.com search and `/web-agent doctor` now use the documented `/v1/search` endpoint. Web and news results appear in the usual search list, with web results first. Result descriptions provide the snippets when present. (#60)

### Fixed
- Research still excludes recognized bot-check pages when their verification message sits outside the section chosen for the question. That page cannot be used as evidence just because another section looks relevant. (#36)
- `/web-agent doctor` no longer repeats the default DuckDuckGo and HTTP backends after listing them in the config summary. It still shows checks and warnings for backends that need them. (#64)
- On pages with several `<article>` sections and no `<main>`, query-based reads now search across the articles. A match in the first article no longer hides an answer in a later one. (#71)

### Breaking
- None.

## [1.12.0] - 2026-09-17
### Added
- A network allow list, under Settings → Backends → Network allow list. web_explore now refuses private and local addresses when the link came from the model or a page it read, so if you genuinely want it to read something on your own network (an internal docs site, a service on localhost), add that range here as a CIDR like `10.0.0.0/24`. Entries are checked when you save, and ones that would allow everything (`0.0.0.0/0`, `::/0`) are rejected, since that would quietly turn the protection off. It is also the fix if every fetch suddenly fails: some proxy apps run in fake-IP mode and make every site look like it lives in `198.18.0.0/15`, and adding that range gets you going again. (#53)
- A "Trust the upstream proxy to enforce private-address restrictions" setting (`backends.network.trustProxyDns`). With a proxy configured, pi-web-agent normally looks each address up itself and asks the proxy to connect to that exact IP, so the proxy can't send a request somewhere else. Some proxies only accept hostnames, and some networks only resolve names inside the proxy. Turning this on hands the hostname to the proxy instead. It is off by default because it moves the address decision to your proxy, and even when it is on, localhost, private IPs typed straight into a link, and anything your own machine resolves to a private address are still refused. `/web-agent doctor` shows the allow list and this setting. (#53)

### Changed
- Search and fetch fallback now act on why a backend failed. Rate limits pause that backend for the time the provider asks (capped at 15 minutes), exhausted quotas and bad API keys skip it until settings change, and timeouts or server errors get one retry. An empty result is treated as a real answer instead of a failure, a private-address refusal or an invalid shared proxy setting never falls back to another backend, and answers say when some search backends were unavailable. DuckDuckGo no longer retries on its own. (#55)

### Fixed
- web_explore no longer fetches private, loopback, or link-local addresses when the link came from the model or a page it read. The check happens where connections are opened, through a local guard proxy, so it also covers redirects, DNS changes, and everything a headless page loads. A web page could previously steer it at cloud metadata endpoints or services on your network. Addresses you configured yourself (search backends, SearXNG, Firecrawl, the proxy) are unaffected. If you do need to reach a private range, add it under Settings → Backends → Network allow list. With an upstream proxy that only accepts hostnames, turn on "Trust the upstream proxy to enforce private-address restrictions". (#53)

### Breaking
- None.

## [1.11.0] - 2026-09-16
### Added
- Optional proxy support. Point web_explore at an HTTP/HTTPS proxy and everything outbound goes through it: search, fetch, Firecrawl, the GitHub/PDF/YouTube readers, doctor health checks, and the headless browser. Off unless you set it, and nothing changes if you don't. Set it in Settings → Backends, and keep credentials in `PI_WEB_AGENT_PROXY_USERNAME` / `PI_WEB_AGENT_PROXY_PASSWORD` rather than in the URL. Thanks to @lo-tp for building this. (#50)

### Changed
- `/web-agent doctor` reports whether the jsdom compat patch is in place, and prints the command to reapply it if it isn't.

### Fixed
- Pi failing to start with `Cannot find module 'punycode/'` or `Set operation called on non-Set object`. The patch for this was only applied at install time, but every pi extension shares one node_modules tree, so installing or updating anything else quietly reverted it. It now reapplies every time the extension loads. Also fixes it picking the wrong copy of the dependency when the shared tree holds more than one. (#34)

### Breaking
- None.

## [1.10.0] - 2026-08-25
### Added
- The zero-config default has a safety net now. When DuckDuckGo blocks a search (which happens fast on VPS and datacenter IPs), web search falls back to Tavily's keyless endpoint, no account or API key needed, so a fresh install still returns results instead of an error. Set `PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK=1` if you'd rather it just fail. (#42)

### Changed
- The keyless DuckDuckGo default is a lot harder to bot-wall. It sends real browser headers and retries once when a page looks blocked, instead of going out as an obvious script and getting bounced on the first request. (#42)

### Fixed
- Blocked searches are labeled honestly. A bot-wall page comes back as "blocked" (which triggers the fallback) instead of "couldn't parse", including the 200-status pages that mix a no-results message with a bot-wall notice. (#42)

### Breaking
- None.

## [1.9.0] - 2026-08-15
### Added
- Search fanout. Ask a hard question and web_explore can now hit several of your configured search backends at once, dedupe the merged results, and rank the pages that more than one provider agreed on to the top. Off by default. Flip it to on or auto in Settings → Backends (auto only fans out when the first provider comes back thin, so easy queries stay cheap). Preview/verbose shows which providers ran and which got skipped. (#35)

### Changed
- None.

### Fixed
- web_explore can finally summarize a link you hand it. Paste a GitHub file/issue/PR, a PDF, or a YouTube URL and ask for a summary: it now reads the actual content (raw source, extracted PDF text, the video transcript) and gives the model the whole thing. 1.8.0 added these readers but then squeezed everything down to a ~180-char snippet before the model ever saw it, so summaries were basically guesswork. Now they're grounded in the real text (long content still capped around 24k characters). (#40, #41)
- Fanout won't stall on a dead provider anymore. Each one gets an 8s timeout, so an unreachable self-hosted SearXNG can't hang a whole research pass. (#35)
- Fanout only offers and queries the providers you've actually set up (keyless DuckDuckGo, SearXNG when you give it a URL, the hosted ones only when their key is present) instead of acting like all six are on. (#35)

### Breaking
- None.

## [1.8.0] - 2026-08-14
### Added
- Read the content behind GitHub, PDF, and YouTube links directly instead of the page shell. GitHub files, issues and PRs come from the API/raw endpoints (optional `GITHUB_TOKEN` raises the rate limit), PDFs are parsed with unpdf, and YouTube links return the transcript (long content capped around 24k characters). All keyless. Scanned PDFs and caption-less videos are caveated rather than failing. (#39, #40, #41)

### Changed
- None.

### Fixed
- None.

### Breaking
- None.

## [1.7.2] - 2026-08-12
### Added
- None.

### Changed
- None.

### Fixed
- Candidate scoring now matches GitHub sources by parsed hostname instead of a `url.includes('github.com/')` substring check that could also match unrelated hosts like `evil.com/github.com/`.
- `decodeHtmlEntities` now decodes `&amp;` last so an already-encoded entity such as `&amp;lt;` no longer collapses into `<` (double-unescape).
- The CI workflow now sets an explicit read-only default `GITHUB_TOKEN` permission.
- Bumped transitive `postcss`, `undici`, and `brace-expansion` in the lockfile to clear reported advisories.

### Breaking
- None.

## [1.7.1] - 2026-07-31
### Added
- None.

### Changed
- None.

### Fixed
- The issue #34 Pi-loader compatibility patch now resolves hoisted and nested `tr46` and `cssstyle` installations correctly instead of assuming they live inside `pi-web-agent/node_modules`.

### Breaking
- None.

## [1.7.0] - 2026-07-17
### Added
- Exa is now available as a hosted search backend for `web_explore`, aimed at research-quality source discovery. Set `EXA_API_KEY` in the environment and choose `exa` from **Settings → Backends**. Closes #2.
- Tavily is now available as a hosted search backend for `web_explore` alongside Exa, DuckDuckGo, SearXNG, Brave, and You.com. Set `TAVILY_API_KEY` and choose `tavily` from **Settings → Backends**. Closes #2.
- Both new backends support optional fallback to DuckDuckGo, and `/web-agent doctor` reports their setup status and validates configured access when a key is present.

### Changed
- Bumped @earendil-works/pi-coding-agent and pi-tui devDependencies to 0.80.10.

### Fixed
- None.

### Breaking
- None.

## [1.6.2] - 2026-07-10
### Added
- None.

### Changed
- None.

### Fixed
- Extension load failure on install (`Cannot find module 'punycode/'` / `Set operation called on non-Set object`) caused by pi's extension loader mishandling a couple of patterns in jsdom's dependency tree (tr46, cssstyle). Added a postinstall step that patches the affected files. Fixes #34

### Breaking
- None.

## [1.6.1] - 2026-07-05
### Added
- None.

### Changed
- None.

### Fixed
- Setting a SearXNG URL from **Settings → Backends** now actually saves, and switches the search provider to `searxng` if it wasn't already selected. Previously the URL was silently discarded unless SearXNG was already the active provider. Reported by @Josephur in #33.
- Same fix applied on the fetch side: setting a Firecrawl URL now switches the fetch provider to `firecrawl` too, instead of leaving it stuck on `http` until you flip it manually.
- Editing the SearXNG/Firecrawl base URL no longer opens a separate nested input prompt on top of the settings list (which could leave the session unresponsive to further input). It's now an inline field in the same list, and pressing Esc there only cancels the field instead of closing the whole settings screen and discarding unrelated pending changes.
- The inline URL field now starts with the cursor at the end of the pre-filled value, so typing right away appends instead of inserting at the front of the string.

### Breaking
- None.

## [1.6.0] - 2026-07-05
### Added
- You.com is now available as a hosted search backend for `web_explore`, selectable alongside DuckDuckGo, SearXNG, and Brave. Set `YDC_API_KEY` in the environment and choose `youcom` from **Settings → Backends**. You.com handles source discovery only; `web_explore` still fetches pages, ranks evidence, handles caveats, and synthesizes the answer itself. Contributed by @ydc-oss-bot in #32 - first outside PR this project has had.
- `/web-agent settings` now treats You.com as a first-class search backend (with optional DuckDuckGo fallback) while keeping API keys out of config files via `YDC_API_KEY`.
- `/web-agent doctor` now reports You.com setup status, warns when `YDC_API_KEY` is missing, and validates configured You.com access when a key is present.

### Changed
- None.

### Fixed
- None.

### Breaking
- None.

## [1.5.1] - 2026-06-22
### Added
- None.

### Changed
- None.

### Fixed
- Updated vulnerable dependency paths reported by `npm audit`, including Vitest, Pi dev tooling, `undici`, `ws`, `protobufjs`, `postcss`, and the Vite docs toolchain override.

### Breaking
- None.

## [1.5.0] - 2026-06-16
### Added
- Added Brave Search as the first hosted search backend for `web_explore`, giving users a high-quality API-backed discovery option without running their own SearXNG instance.
- Added optional Brave → DuckDuckGo fallback so hosted search can degrade gracefully instead of failing hard when the Brave API is unavailable or misconfigured.
- Added a dedicated Brave search adapter that feeds the existing `web_explore` research pipeline, so Brave improves source discovery while the package still handles fetching, ranking, evidence quality, synthesis, and caveats.

### Changed
- `/web-agent settings` now treats Brave as a first-class search backend while keeping API keys out of config files; users configure `PI_WEB_AGENT_BRAVE_API_KEY` in their environment instead.
- `/web-agent doctor` now reports Brave setup status, warns when `PI_WEB_AGENT_BRAVE_API_KEY` is missing, and validates configured Brave access when a key is present.
- Backend config validation and fallback metadata now understand Brave, including clear `fallbackFrom: 'brave'` reporting when DuckDuckGo fallback is used.

### Fixed
- None.

### Breaking
- None.

## [1.4.0] - 2026-06-09
### Added
- Added evidence quality analysis for `web_explore`, including source diversity, unreadable source, bot-check, and possible conflict signals.

### Changed
- `web_explore` now uses source quality signals before deciding whether to answer, search again, or answer with a caveat.
- Partial research caveats are now more specific when evidence is community-only, low-diversity, blocked, or cautionary.

### Fixed
- None.

### Breaking
- None.

## [1.3.0] - 2026-06-04
### Added
- Added direct URL handling in `web_explore` so linked pages are read before search results.
- Added forum/thread source classification for Reddit-style discussions, forums, Stack Overflow, and GitHub issues/discussions.
- Added Playwright-managed Chromium fallback when no local Chromium-family browser is detected.

### Changed
- Discussion-oriented queries now prefer forum/thread results over generic pages.
- `/web-agent doctor` now reports the local-browser headless backend and managed Chromium fallback.

### Fixed
- Preserved direct/thread fetch gaps in bounded research results so unreadable thread sources get explicit caveats.

### Breaking
- None.

## [1.2.0] - 2026-06-01
### Added
- Added backend provider and fallback editing to `/web-agent settings`.
- Added interactive URL prompts for SearXNG and Firecrawl backend setup.

### Changed
- None.

### Fixed
- None.

### Breaking
- None.

## [1.1.0] - 2026-05-25
### Added
- Added explicit opt-in fallback from SearXNG to DuckDuckGo and Firecrawl to HTTP.
- Added supported SearXNG and Firecrawl backend options in config.
- Added env-gated live tests for local SearXNG and Firecrawl instances.

### Changed
- `/web-agent show` and `/web-agent doctor` now report configured backend fallback/options.

### Fixed
- None.

### Breaking
- None.

## [1.0.0] - 2026-05-08
### Added
- Added one-time `pi-web-agent` changelog notices after package updates and `/web-agent changelog` for manual viewing.

### Changed
- Migrated Pi package imports to `@earendil-works/*` after the upstream Pi scope move.

### Fixed
- None.

### Breaking
- This release requires Pi 0.74+. Users on older Pi versions should stay on `@demigodmode/pi-web-agent@0.6.x` until they update Pi.

## [0.6.0] - 2026-05-04
### Added
- Added configurable web backends for `web_explore`, including SearXNG search and Firecrawl fetch support.
- Added backend diagnostics to `/web-agent doctor`, including config validation and self-hosted endpoint checks.
- Added dedicated self-hosted backend docs for connecting existing SearXNG and Firecrawl services.

### Changed
- `/web-agent show` now includes the effective backend configuration.
- `web_explore` now loads the effective backend config while preserving the default DuckDuckGo, HTTP, and local-browser behavior.

### Fixed
- Fixed backend config merging so provider-specific fields do not leak when a higher-precedence config changes providers.
- Kept the configured `web_explore` workflow reusable while backend config is unchanged, avoiding unnecessary backend/cache recreation.

### Breaking
- None.

## [0.5.1] - 2026-05-04
### Added
- None.

### Changed
- None.

### Fixed
- Fixed the Windows browser-resolution test so it is deterministic on Linux CI.

### Breaking
- None.

## [0.5.0] - 2026-05-04
### Added
- Added `/web-agent doctor` to report extension, runtime dependency, and browser detection status.
- Added a `/web-agent` action menu for settings, config display, doctor, and reset actions.

### Changed
- Migrated runtime schema imports from `@sinclair/typebox` to `typebox` for Pi 0.69 compatibility.
- Documented the current headless rendering browser requirement and doctor command.

### Fixed
- Fixed headless browser detection so Chrome, Chromium, Edge, and Brave can be found across Windows, macOS, and Linux instead of only checking Windows Chrome/Edge paths.

### Breaking
- None.

## [0.4.0] - 2026-04-29
### Added
- Made `web_explore` the single public web research tool, with search, fetch, source ranking, and headless escalation handled internally.
- Added adaptive research helpers for query planning, candidate selection, evidence ranking, stop decisions, and answer synthesis.
- Added preview/verbose provenance for `web_explore` showing which internal reader produced each finding.

### Changed
- Simplified `/web-agent` presentation settings to `defaultMode` and `web_explore` only.
- Updated live web evals to treat shell/network fallbacks after `web_explore` as a quality issue.
- Updated the release script to use `npm version --no-git-tag-version` before tagging so package metadata is changed through npm instead of regex replacement.

### Fixed
- Turned successful headless reads into usable `web_explore` evidence instead of returning empty results for dynamic docs pages.
- Filtered headless bot-check/security-verification pages out of research evidence.
- Made empty research results display as “No usable evidence found” instead of looking like a successful synthesis.
- Added the Linux Rollup optional package to the lockfile so GitHub Actions can build from `npm ci` without patch-installing Rollup.

### Breaking
- None.

## [0.3.1] - 2026-04-22
### Added
- None.

### Changed
- Stopped self-upgrading npm inside the publish workflow before install and publish steps.
- Added GitHub release creation to the tag publish workflow.

### Fixed
- Fixed the tag publish workflow so npm publishing no longer fails before `npm ci`.

### Breaking
- None.

## [0.3.0] - 2026-04-22
### Added
- Added compact, preview, and verbose presentation modes for web tool output.
- Added a user-facing `/web-agent` settings UI plus helper commands for showing, resetting, and changing presentation config.
- Added global and project-local presentation config files with project-overrides-global precedence.
- Added docs for presentation settings, config paths, and command usage.

### Changed
- Made compact output the default presentation mode for all web tools.
- Made bare `/web-agent` open the settings UI directly.

### Fixed
- Fixed settings scope switching so global and project drafts do not leak into each other.
- Fixed config persistence so inherited values are not unnecessarily written into lower-precedence config files.
- Fixed command notifications to use supported Pi UI notify levels.

### Breaking
- None.

## [0.2.2] - 2026-04-21
### Added
- Expanded the live web eval so it covers deterministic search failure cases and reports when follow-up web calls were blocked after `web_explore`.

### Changed
- Tightened post-`web_explore` discipline by blocking same-flow low-level web tool churn instead of relying on prompt wording alone.

### Fixed
- Split `web_search` failures into more useful states like no results, parse failures, blocked pages, and fetch failures.
- Catch DuckDuckGo challenge pages that still return HTTP 200 so blocked searches stop looking like vague parser bugs.
- Stopped the model from spiraling into extra `web_search` / `web_fetch` calls after a successful `web_explore` in the live-eval cases.

### Breaking
- None.

## [0.2.1] - 2026-04-20
### Added
- None.

### Changed
- None.

### Fixed
- Added the missing npm `--provenance` flag to the publish workflow so Trusted Publishing can exchange the GitHub OIDC token correctly.

### Breaking
- None.

## [0.2.0] - 2026-04-20
### Added
- Added AGPL licensing, a release foundation test, and changelog-driven release tooling.
- Added GitHub Actions workflows for CI and tag-based npm publishing.
- Added maintainer docs for releases, self-hosted runners, and main branch protection.

### Changed
- Documented the release process in the README.
- Switched npm publishing guidance from `NPM_TOKEN` secrets to npm Trusted Publishing.

### Fixed
- Stopped injecting post-`web_explore` reminder text through a context hook so it no longer leaks into normal sessions.
- Worked around Rollup's missing Linux native package in GitHub Actions so CI and publish jobs run reliably on Ubuntu.

### Breaking
- None.

## [0.1.0] - 2026-04-20

### Added
- Published `@demigodmode/pi-web-agent` as a Pi package.
- Added explicit web research tools for search, HTTP fetch, headless fetch, and bounded exploration.
- Added headless fetch implementation and package install validation.

### Changed
- Tightened follow-up tool discipline after `web_explore`.
- Split package build output from repo-local development tooling.

### Fixed
- Fixed post-`web_explore` reminder handling so it is derived from context instead of shared mutable state.

### Breaking
- None.
