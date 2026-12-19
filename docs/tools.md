# Tools

The public tool surface is intentionally small now.

## Safety with untrusted pages

`web_explore` hands the model page text as quoted reference, with a fixed line saying so before the excerpts. Three checks run on every call:

- Text a reader can't see or open is removed before the page is read. Tabs and collapsed sections are kept.
- An excerpt that speaks to an AI agent directly and asks for something risky (run a command, send data, read secrets, change files, hide something from you, ignore its instructions) stays in the result with a mark after it, and the terminal shows one line naming the source. Docs that only talk about agents, and attack examples quoted in code blocks or blockquotes, are not marked.
- If the query or a link in it contains what looks like a credential, the whole call is refused before anything is searched or fetched.

These are checks, not a sandbox. See [Running safely](/safety) for what they don't cover.

## `web_explore`

The required `query` describes the research question. To continue an earlier direct HTTP text, HTML or rendered page read, pass `more: { url }` alongside it. Add `find` inside `more` to look for matching passages. Follow-ups stay local even if the page expired or the query contains another link.

Direct reads can reuse a page for 30 minutes. Include "check again" with the link to fetch it fresh. Set `results.pageStore` to `false` to clear and disable the in-memory store on the next call. PDF, YouTube, GitHub reader, Firecrawl and repo results are outside the store.

Use `web_explore` for web research questions:

- current docs lookups
- comparing sources
- checking discussions or issues
- getting a recommendation with citations
- finding practical context around a library or API

It runs a bounded research workflow instead of making the model manually chain separate search/fetch/browser tools.

Internally, `web_explore` can do a few things:

- read HTTP/HTTPS links from the prompt before search
- strip common tracking params from direct links
- plan search queries
- run web search through the configured search backend: DuckDuckGo, SearXNG, degoog, Brave, You.com, Exa, Context (opt-in), Tavily, Parallel, Keenable, Firecrawl, or Google SERP
- optionally fan search across multiple configured providers at once when fanout is enabled, dedupe and rerank the merged results
- read GitHub, PDF, and YouTube links through dedicated readers instead of scraping the page
- read a PDF on your disk when you type its absolute path, `~/` path, or `file://` link in your own message
- clone and search a GitHub repo when you paste a repo or folder link
- pick candidate pages
- prefer forum/thread sources when the query asks for discussions
- read pages over HTTP
- escalate selected pages to headless rendering
- keep explicit gaps for unreadable direct/thread sources
- rank evidence
- evaluate source quality and source diversity
- synthesize findings and caveats

Plain-text and Markdown links, such as `llms.txt`, `llms-full.txt`, and raw README or AGENTS.md files (including `raw.githubusercontent.com` links), are read directly. They go through the same passage selection. Ordinary pages are marked the same way when they address an AI agent with a risky request. Files written for agents on purpose, such as `llms.txt`, `AGENTS.md` and `CLAUDE.md`, get a note saying who wrote them and are not marked. Plain-text reads stop at 2 MiB, and the result says the document was longer than what was read. A binary file is refused with the error `The response looks like a binary file, not text.`

The important bit: those internal steps are not separate public tools for normal model use. If more web evidence is needed, the model should call `web_explore` again with a narrower query.

## GitHub, PDF, and YouTube links

You don't do anything special for these. If a GitHub, PDF, or YouTube URL shows up, whether you pasted it or search surfaced it, `web_explore` reads the real content instead of the rendered page:

- GitHub: files come from the raw endpoint, issues and PRs come from the API with their comments, and a repo that turns up in search gives you the README plus a top-level file listing. Public content is keyless. Private content needs `GITHUB_TOKEN` or `gh auth login`. A repo link you type yourself is handled differently, see below.
- PDF: the text is extracted directly. A scanned PDF with no text layer can't be read, so you get a note saying so rather than a silent empty result.
- YouTube: you get the transcript from the captions. A video with no captions gets the same kind of note.
- Reddit: can't be read on plain HTTP fetch. Reddit blocks automated reads, so a reddit.com link you paste fails with that reason and Pi never requests Reddit. Reddit results from search are listed but not opened. If Firecrawl is your configured fetch backend, it gets one try, and the page comes back if it works.

These run behind `web_explore`, so there's still nothing extra to call. Readers take up to 24,000 characters of a long transcript, PDF, file or issue. How much of that reaches the model depends on [result length](#result-length): at Standard, a link you pasted comes back in full (up to that cap), while readers found through search give normal excerpts. A question that's only links ("read https://...") just reads them, without searching the web as well.

## Result length

Result length controls how much content reaches the calling model. It is separate from terminal presentation: `compact`, `preview`, and `verbose` keep their layouts and do not change the tool result budget.

The limit counts findings, excerpts, and research context (`Searched`, `Still open`, and `Try next`). Notices, required-source failures, errors, caveats, source headers, and source IDs stay outside the budget and are never cut.

| Setting | Behavior |
| --- | --- |
| Auto (default) | Uses the model's declared context window: 4% of it at an estimate of four characters per token, with a 1,000-character floor and never more than Standard would produce. |
| Short | 4,000 characters. |
| Medium | 8,000 characters. |
| Standard | No overall character budget; per-source caps apply. |
| Exact number | JSON-only character limit. Finite numbers are rounded down; numbers below 1,000 become 1,000. |

Auto is an estimate from the model's context window. It doesn't count tokens or look at how full the conversation is. Auto uses Standard only if Pi gives no context window at all. Pi reports a custom model without `contextWindow` in `models.json` as 128k, so Auto sizes it for 128k. `/web-agent show` and `/web-agent doctor` show the configured setting and the current model's estimate. When Auto sees a 128k context, they also say: `For custom models, 128k may be Pi's default; set contextWindow in models.json if your model's real context is smaller.`

Set the global default in `~/.pi/agent/extensions/pi-web-agent/config.json` and override it per project in `.pi/extensions/pi-web-agent/config.json`. Project settings layer over global settings. In the Results screen, **Inherit** removes the project override, while **Auto** is an explicit project override. Custom numeric values are preserved in config even though the menu only offers the named choices.

```json
{
  "results": { "lengthLimit": "short" },
  "presentation": { "defaultMode": "compact" }
}
```

At Standard, sources share 10,000 characters of excerpts, with up to three excerpts of 900 characters each per source. Links you pasted go first; search results split what's left evenly in rank order. If a search result's share would be under 300 characters, it's left out and the result says so. GitHub, PDF and YouTube pages found through search count as ordinary sources here. A GitHub, PDF or YouTube link you pasted comes back in full (up to 24,000 characters), outside that pool.

With any other setting, each link you pasted still gets its best excerpt (up to 900 characters) even if that goes over the limit, so a result with many pasted links can run a little long.

Results say why text is missing. `(document longer than what was read)` means the reader hit its cap, and reading again won't get more. A notice that a source "had more relevant text that didn't fit" means the result length cut it; asking about that link with a narrower question will pick a different passage. Text that simply wasn't relevant to the question isn't marked.

## Asking about a GitHub repo

When you put a repo link in your question yourself (`https://github.com/owner/repo`, or a folder link like `https://github.com/owner/repo/tree/main/src/auth`), `web_explore` downloads that repo, searches the code for the words in your question, and answers from the files that match. Each excerpt comes with a link pinned to the exact commit it read, like `https://github.com/owner/repo/blob/<commit>/src/auth/refresh.ts#L40-L95`, so the link still points at the same code after the repo changes.

- Very large repos may be searched only partially; paste a tree or folder link to narrow the search to that directory.
- The search is plain keyword matching, with no model calls. Nearby terms rank higher. It skips vendored folders, lockfiles, source maps, snapshots, standalone SVGs, binaries, and files over 512KB. `dist`, `build`, `target`, and `out` are skipped only at the clone root or at the directory named by a tree or folder link.
- It prefers code over docs and tests. JSON, CSV, TSV, and extensionless project documents named `CHANGELOG`, `LICENSE`, `NOTICE`, `AUTHORS`, `COPYING`, or `CONTRIBUTING` rank lower, as do generated and minified files. It returns up to four files within the usual reader budget.
- The README is added when the search finds little (fewer than two files), and the folder listing when it finds nothing. A general question like "what is this repo?" therefore still gets the README.

- It fetches one exact commit at depth 1, over HTTPS only, and never runs anything from the repo. Folder links limit the folder listing to that folder. They use that folder's README when it has one, or the repository root README otherwise.
- Clones live for your Pi session in a private folder in your temp directory (`pi-web-agent-repos-<your-user-id>`), so follow-up questions about the same repo are instant. They're deleted when the session ends (quit, `/new`, `/resume`, `/fork`, reload), and anything left behind by a crash is cleaned up the next time Pi starts. Idle clones are capped at 1GB in total.
- Limits: a question can contain up to eight direct query links, including at most three repo reads. Further links are reported as `Source limit reached; use a follow-up call for this URL.`
- If a repo can't be read (too big, private without access, `git` missing, clone timed out), its required-source failure stays in the result. Later query links can still be read, but the failed repo is never replaced with its README.
- Private repos work if you're signed in with the GitHub CLI (`gh auth login`) or have `GITHUB_TOKEN` set. The token is sent as an HTTP header, never on the command line.
- It needs `git` 2.32 or newer. `/web-agent doctor` shows a `repo research:` line with your git version and where the GitHub token comes from.
- Repo links that only turn up in search results still get the lighter README reader.
- The search walks at most 20,000 files, 64MB, or 10 seconds. If it hits one of those, the answer says it searched only the first N files and suggests a `/tree/` folder link.
- If GitHub's rate limit is hit, the answer says so and suggests `GITHUB_TOKEN` or `gh auth login`. A repo that doesn't exist, or that your token can't see, gets a "wasn't found" refusal.

## Cancelling and timeouts

Esc on a running `web_explore` stops searches, page fetches, repo clones, and the headless browser. Nothing retries or falls back after a cancel.

Reads that could otherwise hang have timeouts. Page fetches and the GitHub and YouTube readers give up after 15 seconds, PDFs after 60, and Firecrawl scrapes after 45. A page that times out, drops the connection, refuses the port, fails DNS or TLS, or loops on redirects counts as a failed read of that one page. The run moves on to the other sources.

## What Pi shows while a call runs

Every call starts with the same heading. Pi provides the outer shell and `⎿`
marker shown in these examples; the extension only renders the heading and
result content.

```text
web_explore ("Vitest coverage configuration")
  ⎿ Searching: site:vitest.dev coverage providers
```

One activity line is replaced as the work moves between search and reads. It
shows safe, short activity only, never page text or raw provider errors.

For a completed research result with execution-time statistics, all modes begin
with actual counts. Input-validation errors, such as an empty query, have no
research summary:

```text
web_explore ("Vitest coverage configuration")
  ⎿ 3 searches · 4 pages read · 8s
```

`searches` is the number of logical searches that started. Provider fanout or
fallback for one query still counts once. `pages read` is the number of
distinct, successful readable documents, including direct links and successful
repository research. Retries and redirects for the same document count once.

Compact keeps only that summary and required-source notices or a concise
limitation. Preview adds at most three plain findings and deliberately leaves
out reader labels, source lists, and retrieval detail. Verbose adds executed
queries, all findings, sources, evidence, caveats, backend attempts, and a
successful-read breakdown by HTTP, Browser, Firecrawl, GitHub, PDF, YouTube,
and Repository. Repository research is separate from the GitHub reader.

Required-source notices appear before findings in every mode. They give the
requested URL, the reason it could not be read, and say that its requirements
were not checked. The model receives the same findings, evidence,
citations, caveats and notices in compact, preview and verbose modes; only
result length changes how much of it there is. Expanding a result opens the verbose view; saved results keep
the mode selected when they ran, and older saved results use a legacy fallback.

The model also receives up to three short research-context lines: `Searched`
lists searches that actually started, `Still open` lists remaining gaps detected
by rules, and `Try next` suggests up to two unexecuted follow-up queries for a
partial result. These are rule-based hints, not another model's assessment.
`Still open` and `Try next` appear only when a partial result has open gaps.
`Try next` is never offered for link-only requests. Partial search coverage stays
in the caveat rather than `Still open`.
At Standard the block is limited to 1,000 characters; finite result limits can
shorten it along with findings and excerpts. Queries may be shortened for display;
the underlying search is unchanged.
The same context appears in the verbose terminal view. Compact and preview
keep their current layout. Older saved results without these fields remain readable.

The visible mode changes terminal presentation only. It does not create extra
public tools, change the research workflow, or alter the result-length setting.

## When evidence is weak

Sometimes a research pass finds nothing useful. In that case the output says:

```text
No usable evidence found.
```

That is expected. Web pages can be thin, blocked, duplicated, or irrelevant. Forum/thread pages can also render bot checks or noisy app shells. A follow-up `web_explore` call with a more specific query is usually the right next move.

Partial answers may explain the specific quality problem, for example:

```text
Evidence is partial: one or more thread sources could not be read reliably, and the source set was narrow.
```

## A practical rule

If the task is web research, use `web_explore`.

If you need another angle, call `web_explore` again with a better query.
