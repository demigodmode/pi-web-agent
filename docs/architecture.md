# Architecture

The code is split into small modules on purpose.

That is partly for code health, but mostly because this package gets worse fast if search, fetch, browser rendering, and research synthesis all blur together.

## Main boundaries

- `src/extension.ts` wires the package into Pi and registers the public `web_explore` tool
- `src/tools/` contains tool adapters and internal tool-shaped helpers
- `src/search/` holds search backend logic for DuckDuckGo, SearXNG, degoog, Brave, You.com, Exa, Context (opt-in), Tavily, Parallel, Keenable, Firecrawl, and Google SERP
- `src/readers/` handles special-content URLs (GitHub, PDF, YouTube) in front of the plain fetcher
- `src/fetch/` handles HTTP and headless fetch logic, including the network guard and the local guard proxy that every model-chosen connection goes through
- `src/repo/` handles repo research: parsing typed GitHub links, the git runner, the per-session clone cache, and the keyword code search
- `src/abort.ts` holds the shared cancellation helper and the fetch timeouts
- `src/backends/` holds backend config, the factory that wires providers together, provider failure classification, and the fallback policy (cooldowns, one retry, when to fall back)
- `src/extract/` handles readable-content extraction
- `src/orchestration/` handles the bounded research flow
- `src/cache/` holds small cache helpers
- `src/types.ts` defines shared contracts

## Public surface vs internals

The public model-facing web research surface is `web_explore`.

The lower-level capabilities still exist in code, but they are internal steps now:

- search is for discovery, whether it comes from DuckDuckGo, SearXNG, degoog, Brave, You.com, Exa, Context (opt-in), Tavily, Parallel, Keenable, Firecrawl, or Google SERP
- special-content readers handle GitHub, PDF, and YouTube URLs before the plain fetcher sees them
- HTTP fetch is for plain page reads
- headless fetch is for selected browser-rendered reads
- orchestration decides when enough evidence exists and when source-quality concerns need another pass or a caveat

Keeping those responsibilities separate still matters. It lets the package show
provenance like `[HTTP]`, `[Browser]`, `[GitHub]`, `[PDF]`, or
`[YouTube]` in verbose output without forcing the outer model to manually
chain those steps. Preview keeps only plain findings.

## Special-content readers

A GitHub, PDF, or YouTube link handled as a generic web page is mostly useless: you get the GitHub chrome instead of the code, nothing out of a PDF, and a player shell instead of what the video says. So those URLs get their own readers.

A resolver sits in front of the fetcher (wired in `src/backends/factory.ts`). For each URL it asks the readers whether they handle it; the first match reads it and everything else falls through to the normal HTTP → headless path. PDFs served without a `.pdf` extension are also caught after the fetch, by content type. Local PDFs are the exception to the resolver. `src/orchestration/local-pdf-links.ts` finds local PDF references in the query. `src/orchestration/local-pdf-grant.ts` records the ones the user typed: the extension's `input` event feeds it interactive and RPC input (not extension-sent messages), and the grant lives on the Pi session and is dropped on shutdown. The orchestrator reads a local PDF only if the grant allows it. Text that other extensions or RPC clients send in on the user's behalf counts as typed, so the grant trusts what Pi hands the `input` event. `src/readers/local-pdf.ts` opens the file once, checks it is a regular file, reads at most 25 MB, and checks for `%PDF-` within the first 1 KB before parsing. The resolver refuses any `file:` URL that reaches it from a page, search result or redirect. Local references are also stripped from every outbound search query.

Each reader returns the same shape as a normal fetch, so ranking, evidence, and presentation downstream don't know or care where the text came from. Public GitHub content is keyless; private GitHub files, issues, pull requests, and READMEs need `GITHUB_TOKEN` or `gh auth login`. PDFs go through unpdf, and YouTube pulls the caption track. When a reader can't get anything useful (a scanned PDF with no text layer, a video with no captions), it returns a caveat instead of throwing, and the research loop treats it like any other weak read.

## Repo research

A repo or folder link typed into the question takes a different path from the lightweight README reader. `src/repo/` resolves the link to one commit through the GitHub API, clones it at depth 1 over HTTPS into a per-session cache, and searches the files locally with plain keyword matching. The result goes back as the same fetch-shaped response, so ranking and presentation treat it like any other read.

Git runs with its own isolated environment: no system or user git config, only HTTPS allowed, and the token goes in as an HTTP header rather than on the command line. The cache lives in a per-user private folder in the temp directory and is closed when the session ends. When one required repo cannot be read (too big, no `git`, clone timeout, not found, rate limit), its failure remains explicit and the repo is never replaced with a README. Later direct links in the same request can still be read. When the search stops early on a large repo, `src/repo/repo-research.ts` adds a note saying only part of it was searched.

## Cancellation

Pi gives each tool call an `AbortSignal`, and `web_explore` passes it down through the orchestrator to search, HTTP fetch, the readers, the headless browser, the guard proxy, and git. Each layer checks it and stops, so Esc doesn't wait for the research run to finish. A cancel is reported the same way every time and never counts against a provider, so no cooldown, retry, or fallback follows.

Anything that could otherwise hang has its own timeout in `src/abort.ts`: 15 seconds for page fetches and the GitHub and YouTube readers, 60 for PDFs, 45 for Firecrawl. A timeout is a failed read of that one page. A dropped connection, a refused port, a DNS or TLS failure, or a redirect loop on one page is handled the same way, and the run carries on with the other sources.

## Why the split exists

A search result should not be treated as a page read.

A weak HTTP extraction should not be treated as reliable evidence.

A bot-check page should not become a source.

A same-host or community-only source set should not get treated like broad corroboration.

If more evidence is needed, a narrower follow-up `web_explore` call keeps the ranking, citations, and caveats. The extension doesn't stop Pi from using its other tools, though: `gh`, `git`, or anything the user asks for are still fair game for repository, issue, and pull request work.

Those boundaries make failures easier to understand and make it harder for the package to lie by accident.
