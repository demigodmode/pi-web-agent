import {
  BASE_URL_SEARCH_PROVIDERS,
  CLEARABLE_BACKEND_PATHS,
  DEFAULT_BACKEND_CONFIG,
  DUCKDUCKGO_FALLBACK_PROVIDERS,
  endpointProviderForClearPath,
  fanoutPickerProviders,
  isValidProxyUrl,
  mergeBackendConfigLayers,
  resolveSearchBaseUrl,
  stripProxyCredentials,
  validateBackendConfig,
  usableSearchProviders,
  type BackendConfig,
  type BackendConfigOverride
} from '../backends/config.js';
import { browserDoctorLines, checkBackendHealth } from '../backends/doctor.js';
import { repoResearchDoctorLine } from '../repo/doctor.js';
import { parseCidr } from '../fetch/network-guard.js';
import type { SearchProviderName } from '../types.js';
import {
  DynamicBorder,
  getSettingsListTheme,
  type ExtensionAPI
} from '@earendil-works/pi-coding-agent';
import {
  Container,
  Input,
  Key,
  matchesKey,
  SelectList,
  SettingsList,
  Text,
  type Component,
  type SelectItem,
  type SettingItem
} from '@earendil-works/pi-tui';
import {
  DEFAULT_PRESENTATION_CONFIG,
  mergePresentationConfigLayers,
  resolvePresentationMode
} from '../presentation/config.js';
import {
  loadPresentationConfigLayers,
  resetPresentationConfigScope,
  resetResultsConfigScope,
  saveBackendConfigScope,
  savePresentationConfigScope,
  saveResultsConfigScope,
  type LoadedPresentationConfig
} from '../presentation/config-store.js';
import { formatResultLengthLine, openResultsSettingsUi } from './results-settings.js';
import { DEFAULT_RESULTS_CONFIG } from '../results/config.js';
import type { ResultsOverride } from '../results/types.js';
import { BROWSER_PATH_ENV, resolveBrowserExecutable, type BrowserResolutionResult } from '../fetch/browser-resolution.js';
import { createProxyFetch } from '../fetch/proxy-fetch.js';
import { checkJitiCompat } from '../jiti-compat.js';
import { getLatestChangelogEntry } from '../changelog-notice.js';
import { CLEARABLE_PRESENTATION_PATHS } from '../presentation/types.js';
import type {
  PresentationConfig,
  PresentationConfigOverride,
  PresentationEditPath,
  PresentationScope,
  PresentationToolName
} from '../presentation/types.js';

type CommandDeps = {
  load?: () => ReturnType<typeof loadPresentationConfigLayers>;
  save?: (scope: PresentationScope, config: PresentationConfigOverride) => Promise<void>;
  saveBackends?: (scope: PresentationScope, config: BackendConfigOverride) => Promise<void>;
  saveResults?: (scope: PresentationScope, config: ResultsOverride) => Promise<void>;
  reset?: (scope: PresentationScope) => Promise<void>;
  resetResults?: (scope: PresentationScope) => Promise<void>;
  resolveBrowser?: (options?: { configuredPath?: string }) => Promise<BrowserResolutionResult>;
  runtime?: { nodeVersion: string; platform: string; arch: string };
  checkTypebox?: () => Promise<boolean>;
  checkJitiCompat?: () => { pending: string[] };
  checkBackends?: (config: BackendConfig) => Promise<string[]>;
  checkRepoResearch?: () => Promise<string>;
  getChangelog?: () => Promise<string | undefined>;
};

type SettingsUiResult =
  | { action: 'cancel' }
  | { action: 'reset'; scope: PresentationScope }
  | { action: 'save'; scope: PresentationScope; config: PresentationConfig; backends: BackendConfig; presentationEdits?: PresentationEditPath[] };

type WebAgentAction = 'settings' | 'show' | 'doctor' | 'changelog' | 'reset-project' | 'reset-global';
type SettingsSection = 'presentation' | 'backends' | 'results';

const ACTION_MENU_ITEMS: SelectItem[] = [
  { value: 'settings', label: 'Settings', description: 'Edit presentation modes, backends, and result length' },
  { value: 'show', label: 'Show config', description: 'Print effective config paths and modes' },
  { value: 'doctor', label: 'Doctor', description: 'Check runtime dependencies and browser detection' },
  { value: 'changelog', label: 'Changelog', description: 'Show latest package changelog' },
  { value: 'reset-project', label: 'Reset project config', description: 'Delete project-level overrides' },
  { value: 'reset-global', label: 'Reset global config', description: 'Delete global overrides' }
];

const SETTINGS_SECTION_ITEMS: SelectItem[] = [
  { value: 'presentation', label: 'Presentation', description: 'Compact, preview, and verbose output modes' },
  { value: 'results', label: 'Results', description: 'Result length and stored pages' },
  { value: 'backends', label: 'Backends', description: 'Search/fetch providers, URLs, and fallbacks' }
];

function isTuiContext(ctx: any): boolean {
  // Old Pi test harnesses did not expose mode; their custom UI is the TUI path.
  return ctx.mode === 'tui' || (ctx.mode === undefined && typeof ctx.ui?.custom === 'function');
}

async function selectMenuItem<T extends string>(ctx: any, title: string, items: SelectItem[]): Promise<T | undefined> {
  if (isTuiContext(ctx)) return undefined;
  if (ctx.mode !== 'rpc' || typeof ctx.ui?.select !== 'function') return undefined;
  const label = await ctx.ui.select(title, items.map((item) => item.label));
  return items.find((item) => item.label === label)?.value as T | undefined;
}

function interactiveMenuGuidance(): string {
  return 'Interactive menus require the TUI or RPC. Use /web-agent show, /web-agent doctor, /web-agent changelog, /web-agent reset project, /web-agent reset global, or /web-agent mode.';
}

function tuiSettingsGuidance(section: SettingsSection | undefined, loaded: Awaited<LoadedPresentationConfig>): string {
  const target = section ? `${section[0].toUpperCase()}${section.slice(1)} settings` : 'Settings';
  return `${target} requires the TUI. Config files: global ${loaded.global.path}${loaded.global.exists ? '' : ' (missing)'}; project ${loaded.project.path}${loaded.project.exists ? '' : ' (missing)'}.`;
}

export type SettingsDraftState = {
  scope: PresentationScope;
  drafts: Record<PresentationScope, PresentationConfig>;
  backendDrafts: Record<PresentationScope, BackendConfig>;
  presentationEdits: Record<PresentationScope, PresentationEditPath[]>;
  config: PresentationConfig;
  backends: BackendConfig;
};

const PRESENTATION_TOOL_NAMES: PresentationToolName[] = ['web_explore'];

function parseScopeToken(token: string | undefined): PresentationScope | undefined {
  return token === 'global' || token === 'project' ? token : undefined;
}

function clonePresentationConfig(config: PresentationConfig): PresentationConfig {
  return {
    defaultMode: config.defaultMode,
    tools: { ...config.tools }
  };
}

function cloneBackendConfig(config: BackendConfig): BackendConfig {
  return {
    search: {
      ...config.search,
      options: config.search.options ? { ...config.search.options } : undefined,
      fanout: config.search.fanout
        ? { mode: config.search.fanout.mode, providers: config.search.fanout.providers ? [...config.search.fanout.providers] : undefined }
        : undefined
    },
    fetch: {
      ...config.fetch,
      options: config.fetch.options ? { ...config.fetch.options } : undefined
    },
    headless: { ...config.headless },
    proxy: config.proxy ? { ...config.proxy } : undefined,
    network: config.network
      ? { ...config.network, ...(config.network.allowRanges ? { allowRanges: [...config.network.allowRanges] } : {}) }
      : undefined
  };
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function validateBackendUrl(value: string): { ok: true; value: string } | { ok: false; message: string } {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, message: 'Invalid URL. Include http:// or https://.' };
    }

    return { ok: true, value: url.toString().replace(/\/$/, '') };
  } catch {
    return { ok: false, message: 'Invalid URL. Include http:// or https://.' };
  }
}

function splitRanges(value: string): string[] {
  return value
    .split(',')
    .map((range) => range.trim())
    .filter(Boolean);
}

export function validateAllowRanges(value: string): { ok: true; value: string } | { ok: false; message: string } {
  for (const range of splitRanges(value)) {
    const cidr = parseCidr(range);
    if (!cidr) return { ok: false, message: `Not a valid CIDR range: ${range}` };
    if (cidr.prefix === 0) return { ok: false, message: `${range} allows every address. List specific ranges instead.` };
  }
  return { ok: true, value: splitRanges(value).join(', ') };
}

/**
 * The extension re-applies this patch on load, so `pending` here means the
 * patch could not be written (read-only install, permissions, or a dependency
 * whose shape changed). Point at the manual script in that case: it is the
 * same recovery step people have been finding by digging through issue #34.
 */
function formatJitiCompatLine(status: { pending: string[] }): string {
  if (status.pending.length === 0) return 'jsdom compat patch: ok';
  return [
    `jsdom compat patch: needed (${status.pending.join(', ')})`,
    'Run: node ~/.pi/agent/npm/node_modules/@demigodmode/pi-web-agent/scripts/patch-jiti-compat.mjs',
    'then restart Pi.'
  ].join('\n');
}

async function defaultCheckTypebox(): Promise<boolean> {
  try {
    await import('typebox');
    return true;
  } catch {
    return false;
  }
}

function formatSearchOptions(config: BackendConfig['search']) {
  const parts = [
    config.fallback ? `fallback ${config.fallback}` : undefined,
    config.options?.categories?.length ? `categories ${config.options.categories.join(',')}` : undefined,
    config.options?.language ? `language ${config.options.language}` : undefined,
    config.options?.safesearch !== undefined ? `safesearch ${config.options.safesearch}` : undefined,
    config.fanout && config.fanout.mode !== 'off'
      ? `fanout ${config.fanout.mode} (${(config.fanout.providers || usableSearchProviders(config)).join(', ')})`
      : undefined
  ].filter(Boolean);

  return parts.join(' ');
}

function formatFetchOptions(config: BackendConfig['fetch']) {
  return [
    config.fallback ? `fallback ${config.fallback}` : undefined,
    config.options?.formats?.length ? `formats ${config.options.formats.join(',')}` : undefined,
    config.options?.onlyMainContent !== undefined ? `onlyMainContent ${config.options.onlyMainContent}` : undefined
  ].filter(Boolean).join(' ');
}

function formatBackendSummary(config: BackendConfig = DEFAULT_BACKEND_CONFIG) {
  const searchSuffix = formatSearchOptions(config.search);
  const fetchSuffix = formatFetchOptions(config.fetch);
  const searchBase = config.search.baseUrl
    ? `search: ${config.search.provider} (${config.search.baseUrl})`
    : `search: ${config.search.provider}`;
  const fetchBase = config.fetch.baseUrl
    ? `fetch: ${config.fetch.provider} (${config.fetch.baseUrl})`
    : `fetch: ${config.fetch.provider}`;

  return [
    searchSuffix ? `${searchBase} ${searchSuffix}` : searchBase,
    fetchSuffix ? `${fetchBase} ${fetchSuffix}` : fetchBase,
    `headless: ${config.headless.provider}${config.headless.executablePath ? ` (${config.headless.executablePath})` : ''}`,
    config.proxy ? `proxy: ${stripProxyCredentials(config.proxy.url)}` : undefined
  ]
    .filter(Boolean)
    .join('\n');
}

function formatConfigSummary(config: PresentationConfig) {
  const lines = [`defaultMode: ${config.defaultMode}`];

  for (const toolName of PRESENTATION_TOOL_NAMES) {
    lines.push(`${toolName}: ${config.tools[toolName]?.mode ?? 'inherit'}`);
  }

  return lines.join('\n');
}

function buildPresentationSettingsItems(scope: PresentationScope, config: PresentationConfig): SettingItem[] {
  return [
    {
      id: 'scope',
      label: 'Write scope',
      currentValue: scope,
      values: ['project', 'global']
    },
    {
      id: 'defaultMode',
      label: 'Default mode',
      currentValue: config.defaultMode,
      values: ['compact', 'preview', 'verbose']
    },
    ...PRESENTATION_TOOL_NAMES.map((toolName) => ({
      id: `tool:${toolName}`,
      label: toolName,
      currentValue: config.tools[toolName]?.mode ?? 'inherit',
      values: ['inherit', 'compact', 'preview', 'verbose']
    }))
  ];
}

/** Browser path is a local file path, so only blank and surrounding whitespace are checked here. */
export function validateBrowserPath(value: string): { ok: true; value: string } {
  return { ok: true, value: value.trim() };
}

export function createBackendUrlEditor(
  theme: any,
  label: string,
  placeholderUrl: string,
  onOpenChange?: (open: boolean) => void,
  validate: (value: string) => { ok: true; value: string } | { ok: false; message: string } = validateBackendUrl
) {
  return (currentValue: string, done: (selectedValue?: string) => void): Component => {
    onOpenChange?.(true);

    const initialValue = currentValue && currentValue !== 'not set' ? currentValue : placeholderUrl;
    const container = new Container();
    const hint = new Text(theme.fg('muted', `${label} · enter to save · empty clears · esc cancels`), 1, 0);
    const input = new Input();
    input.setValue(initialValue);
    input.handleInput('\x1b[F'); // move cursor to end; setValue leaves it at 0
    input.focused = true;
    const errorText = new Text('', 1, 0);

    const finish = (selectedValue?: string) => {
      onOpenChange?.(false);
      done(selectedValue);
    };

    const showError = (message: string) => {
      errorText.setText(theme.fg('warning', message));
      container.invalidate();
    };

    input.onSubmit = (value: string) => {
      if (!value.trim()) {
        finish('');
        return;
      }

      const validated = validate(value);
      if (!validated.ok) {
        showError(validated.message);
        return;
      }

      finish(validated.value);
    };

    input.onEscape = () => finish(undefined);

    container.addChild(hint);
    container.addChild(input);
    container.addChild(errorText);

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => input.handleInput(data)
    };
  };
}

export function buildBackendSettingsItems(
  scope: PresentationScope,
  backends: BackendConfig,
  theme: any,
  onUrlEditorOpenChange?: (open: boolean) => void
): SettingItem[] {
  const usable = usableSearchProviders(backends.search);
  const pickerProviders = fanoutPickerProviders(backends.search);
  const fanoutMode = backends.search.fanout?.mode ?? 'off';
  // Without an explicit list the implicit set (usable) is what runs, so that is what shows as included.
  const fanoutProviders = backends.search.fanout?.providers ?? usable;

  return [
    {
      id: 'scope',
      label: 'Write scope',
      currentValue: scope,
      values: ['project', 'global']
    },
    {
      id: 'backend:search:provider',
      label: 'Search backend',
      currentValue: backends.search.provider,
      values: ['duckduckgo', 'searxng', 'brave', 'youcom', 'exa', 'context', 'tavily', 'parallel', 'google-serp', 'degoog', 'keenable', 'firecrawl']
    },
    {
      id: 'backend:search:baseUrl',
      label: 'Search endpoint URL',
      // Show the URL the selected provider will actually use, not just the raw baseUrl field.
      currentValue: resolveSearchBaseUrl(backends.search, backends.search.provider) ?? 'not set',
      submenu: createBackendUrlEditor(theme, 'Search endpoint URL', 'http://localhost:8080', onUrlEditorOpenChange)
    },
    {
      id: 'backend:search:fallback',
      label: 'Search fallback',
      currentValue: DUCKDUCKGO_FALLBACK_PROVIDERS.includes(backends.search.provider) ? backends.search.fallback ?? 'off' : 'off',
      values: DUCKDUCKGO_FALLBACK_PROVIDERS.includes(backends.search.provider) ? ['off', 'duckduckgo'] : ['off']
    },
    {
      id: 'backend:search:fanout:mode',
      label: 'Search fanout',
      currentValue: fanoutMode,
      values: ['off', 'on', 'auto']
    },
    ...(fanoutMode !== 'off' ? pickerProviders.map((provider) => ({
      id: `backend:search:fanout:provider:${provider}`,
      label: `  ${provider}`,
      currentValue: fanoutProviders.includes(provider) ? 'included' : 'excluded',
      values: ['included', 'excluded']
    })) : []),
    {
      id: 'backend:secret:brave',
      label: 'Brave API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:youcom',
      label: 'You.com API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:exa',
      label: 'Exa API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:context',
      label: 'Context API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:tavily',
      label: 'Tavily API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:keenable',
      label: 'Keenable API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:google-serp',
      label: 'Google SERP API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:secret:degoog',
      label: 'degoog API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:fetch:provider',
      label: 'Fetch backend',
      currentValue: backends.fetch.provider,
      values: ['http', 'firecrawl']
    },
    {
      id: 'backend:fetch:baseUrl',
      label: 'Firecrawl URL',
      currentValue: backends.fetch.baseUrl ?? 'not set',
      submenu: createBackendUrlEditor(theme, 'Firecrawl base URL', 'http://localhost:3002', onUrlEditorOpenChange)
    },
    {
      id: 'backend:fetch:fallback',
      label: 'Firecrawl fallback',
      currentValue: backends.fetch.provider === 'firecrawl' ? backends.fetch.fallback ?? 'off' : 'off',
      values: backends.fetch.provider === 'firecrawl' ? ['off', 'http'] : ['off']
    },
    {
      id: 'backend:secret:firecrawl',
      label: 'Firecrawl API key',
      currentValue: 'env var',
      values: ['env var']
    },
    {
      id: 'backend:headless:executablePath',
      label: 'Browser path',
      currentValue: backends.headless.executablePath ?? 'not set',
      // Empty by default: pressing enter on an unset path must not quietly point at a guessed binary.
      submenu: createBackendUrlEditor(theme, 'Browser path for headless fetch', '', onUrlEditorOpenChange, validateBrowserPath)
    },
    {
      id: 'backend:env:browserPath',
      label: 'Browser path env var',
      currentValue: BROWSER_PATH_ENV,
      values: [BROWSER_PATH_ENV]
    },
    {
      id: 'backend:proxy:url',
      label: 'Proxy URL',
      currentValue: backends.proxy ? stripProxyCredentials(backends.proxy.url) : 'not set',
      submenu: createBackendUrlEditor(theme, 'HTTP proxy URL', 'http://127.0.0.1:7890', onUrlEditorOpenChange)
    },
    {
      id: 'backend:network:allowRanges',
      label: 'Network allow list',
      currentValue: backends.network?.allowRanges?.length ? backends.network.allowRanges.join(', ') : 'not set',
      submenu: createBackendUrlEditor(
        theme,
        'Private ranges to allow, comma separated CIDRs, e.g. 198.18.0.0/15',
        // No prefilled example: pressing enter on an empty list must not quietly add an exception.
        '',
        onUrlEditorOpenChange,
        validateAllowRanges
      )
    },
    {
      id: 'backend:network:trustProxyDns',
      label: 'Trust the upstream proxy to enforce private-address restrictions',
      currentValue: backends.network?.trustProxyDns ? 'on' : 'off',
      values: ['off', 'on']
    }
  ];
}

function isToolName(value: string): value is PresentationToolName {
  return PRESENTATION_TOOL_NAMES.includes(value as PresentationToolName);
}

function isModeOrInherit(value: string): value is 'inherit' | 'compact' | 'preview' | 'verbose' {
  return ['inherit', 'compact', 'preview', 'verbose'].includes(value);
}

export function getInheritedConfigForScope(
  loaded: Awaited<LoadedPresentationConfig>,
  scope: PresentationScope
): PresentationConfig {
  if (scope === 'global') {
    return DEFAULT_PRESENTATION_CONFIG;
  }

  return mergePresentationConfigLayers(DEFAULT_PRESENTATION_CONFIG, loaded.global.rawConfig);
}

export function getScopeDisplayConfig(
  loaded: Awaited<LoadedPresentationConfig>,
  scope: PresentationScope
): PresentationConfig {
  if (scope === 'global') {
    return mergePresentationConfigLayers(DEFAULT_PRESENTATION_CONFIG, loaded.global.rawConfig);
  }

  return mergePresentationConfigLayers(
    DEFAULT_PRESENTATION_CONFIG,
    loaded.global.rawConfig,
    loaded.project.rawConfig
  );
}

export function getInheritedBackendsForScope(
  loaded: Awaited<LoadedPresentationConfig>,
  scope: PresentationScope
): BackendConfig {
  if (scope === 'global') {
    return DEFAULT_BACKEND_CONFIG;
  }

  return mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, loaded.global.rawBackends);
}

export function getScopeDisplayBackends(
  loaded: Awaited<LoadedPresentationConfig>,
  scope: PresentationScope
): BackendConfig {
  if (scope === 'global') {
    return mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, loaded.global.rawBackends);
  }

  return mergeBackendConfigLayers(
    DEFAULT_BACKEND_CONFIG,
    loaded.global.rawBackends,
    loaded.project.rawBackends
  );
}

export function createSettingsDraftState(
  loaded: Awaited<LoadedPresentationConfig>,
  initialScope: PresentationScope
): SettingsDraftState {
  const drafts = {
    global: getScopeDisplayConfig(loaded, 'global'),
    project: getScopeDisplayConfig(loaded, 'project')
  };
  const backendDrafts = {
    global: getScopeDisplayBackends(loaded, 'global'),
    project: getScopeDisplayBackends(loaded, 'project')
  };

  return {
    scope: initialScope,
    drafts,
    backendDrafts,
    presentationEdits: { global: [], project: [] },
    config: clonePresentationConfig(drafts[initialScope]),
    backends: cloneBackendConfig(backendDrafts[initialScope])
  };
}

export function applySettingsValue(
  state: SettingsDraftState,
  id: string,
  newValue: string
): SettingsDraftState {
  const nextDrafts = {
    global: clonePresentationConfig(state.drafts.global),
    project: clonePresentationConfig(state.drafts.project)
  };
  const nextBackendDrafts = {
    global: cloneBackendConfig(state.backendDrafts.global),
    project: cloneBackendConfig(state.backendDrafts.project)
  };
  const presentationEdits = {
    global: [...state.presentationEdits.global],
    project: [...state.presentationEdits.project]
  };

  let nextScope = state.scope;

  if (id === 'scope' && (newValue === 'project' || newValue === 'global')) {
    nextScope = newValue;
    return {
      scope: nextScope,
      drafts: nextDrafts,
      backendDrafts: nextBackendDrafts,
      presentationEdits,
      config: clonePresentationConfig(nextDrafts[nextScope]),
      backends: cloneBackendConfig(nextBackendDrafts[nextScope])
    };
  }

  const currentDraft = clonePresentationConfig(nextDrafts[nextScope]);
  const currentBackends = cloneBackendConfig(nextBackendDrafts[nextScope]);

  if (id === 'defaultMode' && (newValue === 'compact' || newValue === 'preview' || newValue === 'verbose')) {
    currentDraft.defaultMode = newValue;
    if (!presentationEdits[nextScope].includes('defaultMode')) presentationEdits[nextScope].push('defaultMode');
  }

  if (id.startsWith('tool:')) {
    const toolName = id.slice('tool:'.length) as PresentationToolName;
    const nextTools = { ...currentDraft.tools };

    if (newValue === 'inherit') {
      delete nextTools[toolName];
    } else if (
      newValue === 'compact' ||
      newValue === 'preview' ||
      newValue === 'verbose'
    ) {
      nextTools[toolName] = { mode: newValue };
    }

    currentDraft.tools = nextTools;
    const path = `tools.${toolName}` as PresentationEditPath;
    if ((CLEARABLE_PRESENTATION_PATHS as readonly string[]).includes(path) && isModeOrInherit(newValue) && !presentationEdits[nextScope].includes(path)) {
      presentationEdits[nextScope].push(path);
    }
  }

  if (id === 'backend:search:provider' && (newValue === 'duckduckgo' || newValue === 'searxng' || newValue === 'brave' || newValue === 'youcom' || newValue === 'exa' || newValue === 'context' || newValue === 'tavily' || newValue === 'parallel' || newValue === 'google-serp' || newValue === 'degoog' || newValue === 'keenable' || newValue === 'firecrawl')) {
    const oldProvider = currentBackends.search.provider as SearchProviderName;
    currentBackends.search.provider = newValue as SearchProviderName;

    // Switching between endpoint providers drops the old URL: one provider's endpoint must never be used by the other.
    if (oldProvider !== newValue && BASE_URL_SEARCH_PROVIDERS.includes(oldProvider) && BASE_URL_SEARCH_PROVIDERS.includes(newValue as SearchProviderName)) {
      delete currentBackends.search.baseUrl;
    }

    // baseUrl belongs to the endpoint-backed providers; the others drop it.
    if (!BASE_URL_SEARCH_PROVIDERS.includes(newValue as SearchProviderName)) {
      delete currentBackends.search.baseUrl;
    }
    if (newValue !== 'searxng') {
      delete currentBackends.search.options;
    }
    if (newValue === 'duckduckgo') {
      delete currentBackends.search.fallback;
    }
  }

  if (id === 'backend:search:fallback') {
    if (newValue === 'duckduckgo' && DUCKDUCKGO_FALLBACK_PROVIDERS.includes(currentBackends.search.provider)) {
      currentBackends.search.fallback = 'duckduckgo';
    } else {
      delete currentBackends.search.fallback;
    }
  }

  if (id === 'backend:search:fanout:mode') {
    if (newValue === 'off') {
      currentBackends.search.fanout = { mode: 'off' };
    } else if (newValue === 'on' || newValue === 'auto') {
      currentBackends.search.fanout = {
        mode: newValue,
        providers: undefined
      };
    }
  }

  if (id.startsWith('backend:search:fanout:provider:')) {
    const providerName = id.slice('backend:search:fanout:provider:'.length) as SearchProviderName;
    const usableProviders = usableSearchProviders(currentBackends.search);
    const pickerProviders = fanoutPickerProviders(currentBackends.search);

    // Ensure fanout exists
    if (!currentBackends.search.fanout) {
      currentBackends.search.fanout = { mode: 'on', providers: undefined };
    }

    // Materialize the provider list if it's currently undefined; use usable providers instead of all
    const currentProviders = currentBackends.search.fanout.providers ?? usableProviders;

    if (newValue === 'excluded') {
      // Remove the provider from the list
      const filtered: SearchProviderName[] = currentProviders.filter((p) => p !== providerName);
      // never allow an empty set: keep at least one provider (empty would be read as "all")
      if (filtered.length > 0) {
        currentBackends.search.fanout.providers = filtered;
      }
    } else if (newValue === 'included') {
      // Add the provider back, maintaining canonical order using usable providers
      // Order follows the picker. Members the picker no longer offers (a key was removed) are kept, so
      // including one provider never drops another from the saved list.
      const ordered = [...pickerProviders, ...currentProviders.filter((p) => !pickerProviders.includes(p))];
      const result: SearchProviderName[] = ordered.filter((p) => currentProviders.includes(p) || p === providerName);
      currentBackends.search.fanout.providers = result;
    }
  }

  if (id === 'backend:search:baseUrl') {
    const selectedProvider = currentBackends.search.provider as SearchProviderName;
    if (newValue.trim()) {
      // Keep an endpoint-backed provider (searxng, google-serp, degoog); anything else is promoted to searxng.
      if (!BASE_URL_SEARCH_PROVIDERS.includes(selectedProvider)) {
        currentBackends.search.provider = 'searxng';
      }
      currentBackends.search.baseUrl = newValue.trim();
      // Remove the selected provider's entry from baseUrls so baseUrl takes effect
      if (currentBackends.search.baseUrls?.[selectedProvider]) {
        const newBaseUrls = { ...currentBackends.search.baseUrls };
        delete newBaseUrls[selectedProvider];
        currentBackends.search.baseUrls = Object.keys(newBaseUrls).length > 0 ? newBaseUrls : undefined;
      }
    } else {
      delete currentBackends.search.baseUrl;
      // When clearing, also remove from baseUrls
      if (currentBackends.search.baseUrls?.[selectedProvider]) {
        const newBaseUrls = { ...currentBackends.search.baseUrls };
        delete newBaseUrls[selectedProvider];
        currentBackends.search.baseUrls = Object.keys(newBaseUrls).length > 0 ? newBaseUrls : undefined;
      }
    }
  }

  if (id === 'backend:fetch:provider' && (newValue === 'http' || newValue === 'firecrawl')) {
    currentBackends.fetch.provider = newValue;
    if (newValue === 'http') {
      delete currentBackends.fetch.fallback;
    }
  }

  if (id === 'backend:fetch:fallback') {
    if (newValue === 'http' && currentBackends.fetch.provider === 'firecrawl') {
      currentBackends.fetch.fallback = 'http';
    } else if (newValue === 'off' || currentBackends.fetch.provider !== 'firecrawl') {
      delete currentBackends.fetch.fallback;
    }
  }

  if (id === 'backend:fetch:baseUrl') {
    if (newValue.trim()) {
      currentBackends.fetch.provider = 'firecrawl';
      currentBackends.fetch.baseUrl = newValue.trim();
    } else {
      delete currentBackends.fetch.baseUrl;
    }
  }

  if (id === 'backend:headless:executablePath') {
    if (newValue.trim()) {
      currentBackends.headless = { ...currentBackends.headless, executablePath: newValue.trim() };
    } else {
      const { executablePath: _executablePath, ...headless } = currentBackends.headless;
      currentBackends.headless = headless;
    }
  }

  if (id === 'backend:proxy:url') {
    if (newValue.trim()) {
      currentBackends.proxy = { ...currentBackends.proxy, url: newValue.trim() };
    } else {
      delete currentBackends.proxy;
    }
  }

  if (id === 'backend:network:allowRanges') {
    const ranges = splitRanges(newValue);
    const next = { ...currentBackends.network };
    if (ranges.length > 0) {
      next.allowRanges = ranges;
    } else {
      delete next.allowRanges;
    }
    if (Object.keys(next).length > 0) {
      currentBackends.network = next;
    } else {
      delete currentBackends.network;
    }
  }

  if (id === 'backend:network:trustProxyDns') {
    currentBackends.network = { ...currentBackends.network, trustProxyDns: newValue === 'on' };
  }

  nextDrafts[nextScope] = currentDraft;
  nextBackendDrafts[nextScope] = currentBackends;

  return {
    scope: nextScope,
    drafts: nextDrafts,
    backendDrafts: nextBackendDrafts,
    presentationEdits,
    config: clonePresentationConfig(nextDrafts[nextScope]),
    backends: cloneBackendConfig(nextBackendDrafts[nextScope])
  };
}

export function collapsePresentationConfigToOverride(
  config: PresentationConfig,
  inheritedConfig: PresentationConfig,
  existingOverride?: PresentationConfigOverride,
  editedFields: readonly PresentationEditPath[] = []
): PresentationConfigOverride {
  const edited = new Set(editedFields);
  const cleared = CLEARABLE_PRESENTATION_PATHS.filter((path) => {
    const toolName = path.slice('tools.'.length) as PresentationToolName;
    return !config.tools[toolName] && (inheritedConfig.tools[toolName] !== undefined ||
      existingOverride?.tools[toolName] !== undefined || existingOverride?.cleared?.includes(path) || edited.has(path));
  });
  const tools = Object.fromEntries(
    CLEARABLE_PRESENTATION_PATHS.flatMap((path) => {
      const toolName = path.slice('tools.'.length) as PresentationToolName;
      const configuredMode = config.tools[toolName]?.mode;
      if (!configuredMode) {
        return [];
      }

      const inheritedMode = resolvePresentationMode(toolName, inheritedConfig);
      if (!existingOverride?.tools[toolName] && !edited.has(path) && configuredMode === inheritedMode) {
        return [];
      }

      return [[toolName, { mode: configuredMode }]];
    })
  ) as PresentationConfigOverride['tools'];

  return {
    ...(cleared.length ? { cleared } : {}),
    defaultMode:
      existingOverride?.defaultMode !== undefined || edited.has('defaultMode') || config.defaultMode !== inheritedConfig.defaultMode
        ? config.defaultMode : undefined,
    tools
  };
}

function backendValueAtPath(config: BackendConfig, path: string): unknown {
  const provider = endpointProviderForClearPath(path);
  if (provider) return resolveSearchBaseUrl(config.search, provider);
  return path.split('.').reduce<unknown>((value, key) =>
    value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined, config);
}

export function collapseBackendConfigToOverride(
  config: BackendConfig,
  inheritedConfig: BackendConfig,
  existingOverride?: BackendConfigOverride
): BackendConfigOverride {
  const override: BackendConfigOverride = {};
  const removedEndpoints = BASE_URL_SEARCH_PROVIDERS.filter((provider) =>
    resolveSearchBaseUrl(inheritedConfig.search, provider) !== undefined && resolveSearchBaseUrl(config.search, provider) === undefined
  );
  // baseUrl belongs to the inherited endpoint provider when it has one; otherwise it is the legacy SearXNG key.
  const legacyProvider = BASE_URL_SEARCH_PROVIDERS.includes(inheritedConfig.search.provider) ? inheritedConfig.search.provider : 'searxng';
  const removed = CLEARABLE_BACKEND_PATHS.filter((path) =>
    path !== 'search.baseUrls' &&
    !(path === 'search.baseUrl' && removedEndpoints.includes(legacyProvider)) &&
    !removedEndpoints.some((provider) => path === `search.baseUrls.${provider}`) &&
    backendValueAtPath(inheritedConfig, path) !== undefined &&
    backendValueAtPath(config, path) === undefined
  );
  // A parent deletion already removes its children.
  const paths = removed.filter((path) => !removed.some((parent) => path.startsWith(`${parent}.`)));
  // New proxy and network deletions use the existing disable forms.
  const markers = paths.filter((path) => path !== 'proxy' && path !== 'network' && path !== 'network.allowRanges');
  const preserved = existingOverride?.cleared?.filter((path) =>
    (CLEARABLE_BACKEND_PATHS as readonly string[]).includes(path) && backendValueAtPath(config, path) === undefined
  ) ?? [];
  const cleared = [...new Set([...markers, ...preserved])];
  if (cleared.length) override.cleared = cleared;

  if (!sameJson(config.search, inheritedConfig.search)) {
    const baseUrls = Object.fromEntries(Object.entries(config.search.baseUrls ?? {}).filter(([provider, url]) =>
      url !== undefined && url !== inheritedConfig.search.baseUrls?.[provider as SearchProviderName]
    ));
    const changedBaseUrls = Object.keys(baseUrls).length ? { baseUrls } : {};
    const { baseUrls: _baseUrls, ...search } = config.search;
    override.search = config.search.provider !== inheritedConfig.search.provider
      ? { ...search, ...changedBaseUrls }
      : {
          ...(config.search.baseUrl !== inheritedConfig.search.baseUrl ? { baseUrl: config.search.baseUrl } : {}),
          ...changedBaseUrls,
          ...(config.search.keyHeader !== inheritedConfig.search.keyHeader ? { keyHeader: config.search.keyHeader } : {}),
          ...(config.search.fallback !== inheritedConfig.search.fallback ? { fallback: config.search.fallback } : {}),
          ...(!sameJson(config.search.options, inheritedConfig.search.options) ? { options: config.search.options } : {}),
          ...(!sameJson(config.search.fanout, inheritedConfig.search.fanout) ? { fanout: config.search.fanout } : {})
        };

    if (config.search.provider !== inheritedConfig.search.provider) {
      override.search.provider = config.search.provider;
    } else if (Object.keys(override.search).length === 0) {
      delete override.search;
    }
  }

  if (!sameJson(config.fetch, inheritedConfig.fetch)) {
    override.fetch = config.fetch.provider !== inheritedConfig.fetch.provider
      ? { ...config.fetch, apiKey: undefined }
      : {
          ...(config.fetch.baseUrl !== inheritedConfig.fetch.baseUrl ? { baseUrl: config.fetch.baseUrl } : {}),
          ...(config.fetch.fallback !== inheritedConfig.fetch.fallback ? { fallback: config.fetch.fallback } : {}),
          ...(!sameJson(config.fetch.options, inheritedConfig.fetch.options) ? { options: config.fetch.options } : {})
        };

    delete override.fetch.apiKey;

    if (config.fetch.provider !== inheritedConfig.fetch.provider) {
      override.fetch.provider = config.fetch.provider;
    } else if (Object.keys(override.fetch).length === 0) {
      delete override.fetch;
    }
  }

  if (!sameJson(config.headless, inheritedConfig.headless)) {
    override.headless = { ...config.headless };
  }

  if (!sameJson(config.proxy, inheritedConfig.proxy)) {
    if (config.proxy) {
      const { password: _password, ...proxy } = config.proxy;
      override.proxy = { ...proxy };
    } else if (inheritedConfig.proxy) {
      // The proxy was cleared at this scope; record an explicit disable so it
      // overrides a proxy set in a lower (e.g. global) layer.
      override.proxy = { url: '' };
    }
  }
  if (!config.proxy && existingOverride?.proxy?.url === '') override.proxy = { url: '' };

  if (!sameJson(config.network, inheritedConfig.network)) {
    if (config.network) {
      override.network = {
        ...config.network,
        ...(config.network.allowRanges ? { allowRanges: [...config.network.allowRanges] } : {})
      };
      // Cleared at this scope: an explicit empty list overrides the parent's.
      if (!config.network.allowRanges && inheritedConfig.network?.allowRanges) override.network.allowRanges = [];
    } else if (inheritedConfig.network) {
      override.network = {
        ...(inheritedConfig.network.allowRanges ? { allowRanges: [] } : {}),
        ...(inheritedConfig.network.trustProxyDns ? { trustProxyDns: false } : {})
      };
    }
  }

  return override;
}

export function handleSettingsShortcut(data: string): { action: 'cancel' | 'reset' | 'save' } | undefined {
  if (matchesKey(data, Key.escape)) {
    return { action: 'cancel' };
  }

  if (matchesKey(data, Key.ctrl('r'))) {
    return { action: 'reset' };
  }

  if (matchesKey(data, Key.ctrl('s'))) {
    return { action: 'save' };
  }

  return undefined;
}

function resetPromptText(scope: PresentationScope, path: string): string {
  return `Reset ${scope} settings? This deletes ${path}. Press Ctrl+R again to confirm, Esc to cancel.`;
}

async function openActionMenu(ctx: any): Promise<WebAgentAction | undefined> {
  const selected = await selectMenuItem<WebAgentAction>(ctx, 'pi-web-agent', ACTION_MENU_ITEMS);
  if (!isTuiContext(ctx)) return selected;

  return ctx.ui.custom((tui: any, theme: any, _kb: unknown, done: (value: WebAgentAction | undefined) => void) => {
    const container = new Container();

    container.addChild(new DynamicBorder((text: string) => theme.fg('accent', text)));
    container.addChild(new Text(theme.fg('accent', theme.bold('pi-web-agent')), 1, 0));

    const list = new SelectList(ACTION_MENU_ITEMS, Math.min(ACTION_MENU_ITEMS.length, 8), {
      selectedPrefix: (text: string) => theme.fg('accent', text),
      selectedText: (text: string) => theme.fg('accent', text),
      description: (text: string) => theme.fg('muted', text),
      scrollInfo: (text: string) => theme.fg('dim', text),
      noMatch: (text: string) => theme.fg('warning', text)
    });

    list.onSelect = (item) => done(item.value as WebAgentAction);
    list.onCancel = () => done(undefined);
    container.addChild(list);
    container.addChild(new Text(theme.fg('dim', '↑↓ navigate • enter select • esc cancel'), 1, 0));
    container.addChild(new DynamicBorder((text: string) => theme.fg('accent', text)));

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        list.handleInput?.(data);
        tui.requestRender?.();
      }
    };
  });
}

async function openSettingsSectionMenu(ctx: any): Promise<SettingsSection | undefined> {
  const selected = await selectMenuItem<SettingsSection>(ctx, 'pi-web-agent settings', SETTINGS_SECTION_ITEMS);
  if (!isTuiContext(ctx)) return selected;

  return ctx.ui.custom((tui: any, theme: any, _kb: unknown, done: (value: SettingsSection | undefined) => void) => {
    const container = new Container();

    container.addChild(new DynamicBorder((text: string) => theme.fg('accent', text)));
    container.addChild(new Text(theme.fg('accent', theme.bold('pi-web-agent settings')), 1, 0));

    const list = new SelectList(SETTINGS_SECTION_ITEMS, SETTINGS_SECTION_ITEMS.length, {
      selectedPrefix: (text: string) => theme.fg('accent', text),
      selectedText: (text: string) => theme.fg('accent', text),
      description: (text: string) => theme.fg('muted', text),
      scrollInfo: (text: string) => theme.fg('dim', text),
      noMatch: (text: string) => theme.fg('warning', text)
    });

    list.onSelect = (item) => done(item.value as SettingsSection);
    list.onCancel = () => done(undefined);
    container.addChild(list);
    container.addChild(new Text(theme.fg('dim', '↑↓ navigate • enter select • esc cancel'), 1, 0));
    container.addChild(new DynamicBorder((text: string) => theme.fg('accent', text)));

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        list.handleInput?.(data);
        tui.requestRender?.();
      }
    };
  });
}

async function openPresentationSettingsUi(
  ctx: any,
  loaded: Awaited<LoadedPresentationConfig>,
  initialScope: PresentationScope
): Promise<SettingsUiResult | undefined> {
  return ctx.ui.custom((_tui: unknown, theme: any, _kb: unknown, done: (value: SettingsUiResult) => void) => {
    let state = createSettingsDraftState(loaded, initialScope);
    let settingsList: SettingsList;
    let resetPending = false;

    const container = new Container();
    container.addChild(new Text(theme.fg('accent', theme.bold('pi-web-agent · presentation')), 1, 1));
    const hint = new Text(theme.fg('muted', 'Ctrl+S save · Ctrl+R reset scope (press twice) · Esc cancel'), 1, 2);
    container.addChild(hint);

    const updateHint = () => {
      hint.setText(
        resetPending
          ? theme.fg('warning', resetPromptText(state.scope, loaded[state.scope].path))
          : theme.fg('muted', 'Ctrl+S save · Ctrl+R reset scope (press twice) · Esc cancel')
      );
      container.invalidate();
    };

    const rebuildSettingsList = () => {
      if (settingsList) {
        container.removeChild(settingsList);
      }

      settingsList = new SettingsList(
        buildPresentationSettingsItems(state.scope, state.config),
        Math.min(PRESENTATION_TOOL_NAMES.length + 8, 18),
        getSettingsListTheme(),
        (id, newValue) => {
          state = applySettingsValue(state, id, newValue);
          rebuildSettingsList();
          settingsList.selectItem(id);
          container.invalidate();
        },
        () => done({ action: 'cancel' }),
        { enableSearch: true }
      );

      container.addChild(settingsList);
    };

    rebuildSettingsList();

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        const shortcut = handleSettingsShortcut(data);

        if (resetPending) {
          // Any key other than a second Ctrl+R just drops the pending reset.
          resetPending = false;
          updateHint();
          if (shortcut?.action === 'reset') {
            done({ action: 'reset', scope: state.scope });
          }
          return;
        }

        if (shortcut?.action === 'cancel') {
          done({ action: 'cancel' });
          return;
        }

        if (shortcut?.action === 'reset') {
          resetPending = true;
          updateHint();
          return;
        }

        if (shortcut?.action === 'save') {
          done({ action: 'save', scope: state.scope, config: state.config, backends: state.backends, presentationEdits: state.presentationEdits[state.scope] });
          return;
        }

        settingsList.handleInput?.(data);
      }
    };
  });
}

async function openBackendSettingsUi(
  ctx: any,
  loaded: Awaited<LoadedPresentationConfig>,
  initialScope: PresentationScope
): Promise<SettingsUiResult | undefined> {
  return ctx.ui.custom((_tui: unknown, theme: any, _kb: unknown, done: (value: SettingsUiResult) => void) => {
    let state = createSettingsDraftState(loaded, initialScope);
    let settingsList: SettingsList;
    let urlEditorOpen = false;
    let resetPending = false;

    const container = new Container();
    container.addChild(new Text(theme.fg('accent', theme.bold('pi-web-agent · backends')), 1, 1));
    const hint = new Text(theme.fg('muted', 'Ctrl+S save · Ctrl+R reset scope (press twice) · Esc cancel · API keys stay in env vars'), 1, 2);
    container.addChild(hint);

    const updateHint = () => {
      hint.setText(
        resetPending
          ? theme.fg('warning', resetPromptText(state.scope, loaded[state.scope].path))
          : theme.fg('muted', 'Ctrl+S save · Ctrl+R reset scope (press twice) · Esc cancel · API keys stay in env vars')
      );
      container.invalidate();
    };

    const rebuildSettingsList = () => {
      if (settingsList) {
        container.removeChild(settingsList);
      }

      settingsList = new SettingsList(
        buildBackendSettingsItems(state.scope, state.backends, theme, (open) => {
          urlEditorOpen = open;
        }),
        12,
        getSettingsListTheme(),
        (id, newValue) => {
          state = applySettingsValue(state, id, newValue);
          rebuildSettingsList();
          settingsList.selectItem(id);
          container.invalidate();
        },
        () => done({ action: 'cancel' }),
        { enableSearch: true }
      );

      container.addChild(settingsList);
    };

    rebuildSettingsList();

    return {
      render: (width: number) => container.render(width),
      invalidate: () => container.invalidate(),
      handleInput: (data: string) => {
        // While the inline URL editor is open, let it (and its own Escape/Enter
        // handling) consume input first — otherwise these shortcuts close the
        // whole settings UI out from under an in-progress edit.
        if (urlEditorOpen) {
          settingsList.handleInput?.(data);
          return;
        }

        const shortcut = handleSettingsShortcut(data);

        if (resetPending) {
          // Any key other than a second Ctrl+R just drops the pending reset.
          resetPending = false;
          updateHint();
          if (shortcut?.action === 'reset') {
            done({ action: 'reset', scope: state.scope });
          }
          return;
        }

        if (shortcut?.action === 'cancel') {
          done({ action: 'cancel' });
          return;
        }

        if (shortcut?.action === 'reset') {
          resetPending = true;
          updateHint();
          return;
        }

        if (shortcut?.action === 'save') {
          done({ action: 'save', scope: state.scope, config: state.config, backends: state.backends });
          return;
        }

        settingsList.handleInput?.(data);
      }
    };
  });
}

export function registerWebAgentConfigCommands(pi: ExtensionAPI, deps: CommandDeps = {}) {
  const load = deps.load ?? (() => loadPresentationConfigLayers());
  const save = deps.save ?? ((scope, config) => savePresentationConfigScope({}, scope, config));
  const saveBackends = deps.saveBackends ?? ((scope, config) => saveBackendConfigScope({}, scope, config));
  const saveResults = deps.saveResults ?? ((scope, config) => saveResultsConfigScope({}, scope, config));
  const reset = deps.reset ?? ((scope) => resetPresentationConfigScope({}, scope));
  const resetResults = deps.resetResults ?? ((scope) => resetResultsConfigScope({}, scope));
  const resolveBrowser = deps.resolveBrowser ?? ((options?: { configuredPath?: string }) =>
    resolveBrowserExecutable({ configuredPath: options?.configuredPath }));
  const runtime = deps.runtime ?? {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch
  };
  const checkTypebox = deps.checkTypebox ?? defaultCheckTypebox;
  const checkCompat = deps.checkJitiCompat ?? checkJitiCompat;
  const checkBackends = deps.checkBackends ?? ((config: BackendConfig) =>
    checkBackendHealth(config, {
      // An invalid proxy url is reported by validateBackendConfig below; never
      // build a proxy agent from it (no connectivity check is attempted).
      fetchImpl:
        config.proxy && isValidProxyUrl(config.proxy.url) ? createProxyFetch(config.proxy) : fetch
    })
  );
  const checkRepoResearch = deps.checkRepoResearch ?? (() => repoResearchDoctorLine());
  const getChangelog = deps.getChangelog ?? (() => getLatestChangelogEntry());

  pi.registerCommand('web-agent', {
    description: 'Open settings or manage pi-web-agent presentation config',
    handler: async (args, ctx) => {
      let [action, maybeScope] = (args ?? '').trim().split(/\s+/).filter(Boolean);

      if (!action) {
        if (!isTuiContext(ctx) && ctx.mode !== 'rpc') {
          ctx.ui.notify(interactiveMenuGuidance(), 'info');
          return;
        }
        const selectedAction = await openActionMenu(ctx);
        if (!selectedAction) return;

        if (selectedAction === 'reset-project') {
          action = 'reset';
          maybeScope = 'project';
        } else if (selectedAction === 'reset-global') {
          action = 'reset';
          maybeScope = 'global';
        } else {
          action = selectedAction;
        }
      }

      if (action === 'doctor') {
        const [typeboxOk, loaded] = await Promise.all([checkTypebox(), load()]);
        const backendConfig = loaded.effectiveBackends ?? DEFAULT_BACKEND_CONFIG;
        const backendIssues = validateBackendConfig(backendConfig);
        const backendHealth = await checkBackends(backendConfig);
        const repoResearchLine = await checkRepoResearch();
        const browser = await resolveBrowser({ configuredPath: backendConfig.headless.executablePath });
        const lines = [
          'pi-web-agent: loaded',
          `runtime: node ${runtime.nodeVersion} ${runtime.platform} ${runtime.arch}`,
          `typebox: ${typeboxOk ? 'ok' : 'missing'}`,
          formatJitiCompatLine(checkCompat()),
          formatBackendSummary(backendConfig),
          `network allow list: ${backendConfig.network?.allowRanges?.length ? backendConfig.network.allowRanges.join(', ') : 'none'}`,
          `trust upstream proxy for private addresses: ${backendConfig.network?.trustProxyDns ? 'on' : 'off'}`,
          formatResultLengthLine(loaded.effectiveResults ?? DEFAULT_RESULTS_CONFIG, ctx.model),
          backendIssues.length > 0 ? `backend config: warning\n${backendIssues.join('\n')}` : 'backend config: ok',
          ...backendHealth,
          repoResearchLine
        ];

        lines.push(...browserDoctorLines(browser));

        ctx.ui.notify(lines.join('\n'), 'info');
        return;
      }

      if (action === 'show') {
        const loaded = await load();
        ctx.ui.notify(
          [
            formatConfigSummary(loaded.effectiveConfig),
            formatBackendSummary(loaded.effectiveBackends ?? DEFAULT_BACKEND_CONFIG),
            formatResultLengthLine(loaded.effectiveResults ?? DEFAULT_RESULTS_CONFIG, ctx.model),
            `global: ${loaded.global.path}${loaded.global.exists ? '' : ' (missing)'}`,
            `project: ${loaded.project.path}${loaded.project.exists ? '' : ' (missing)'}`
          ].join('\n'),
          'info'
        );
        return;
      }

      if (action === 'changelog') {
        const changelog = await getChangelog();
        ctx.ui.notify(changelog ?? 'No pi-web-agent changelog entries found.', 'info');
        return;
      }

      if (action === 'reset') {
        const scope = parseScopeToken(maybeScope) ?? 'project';

        if (ctx.hasUI) {
          const loaded = await load();
          const confirmed = await ctx.ui.confirm(
            `Reset ${scope} settings?`,
            `This deletes ${loaded[scope].path}, including presentation, backend, and result-length settings.`
          );
          if (!confirmed) {
            ctx.ui.notify('Reset cancelled.', 'info');
            return;
          }
        }

        await reset(scope);
        ctx.ui.notify(`Reset ${scope} config`, 'info');
        return;
      }

      if (action === 'mode') {
        const [, first, second] = (args ?? '').trim().split(/\s+/).filter(Boolean);
        const loaded = await load();
        const scope: PresentationScope = 'project';
        const baseConfig = getScopeDisplayConfig(loaded, scope);
        const inheritedConfig = getInheritedConfigForScope(loaded, scope);

        if (first && isModeOrInherit(first) && first !== 'inherit') {
          await save(scope, collapsePresentationConfigToOverride({ ...baseConfig, defaultMode: first }, inheritedConfig, loaded[scope].rawConfig, ['defaultMode']));
          ctx.ui.notify(`Saved project default mode = ${first}`, 'info');
          return;
        }

        if (first && second && isToolName(first) && isModeOrInherit(second)) {
          const nextTools = { ...baseConfig.tools };

          if (second === 'inherit') {
            delete nextTools[first];
          } else {
            nextTools[first] = { mode: second };
          }

          await save(
            scope,
            collapsePresentationConfigToOverride({ ...baseConfig, tools: nextTools }, inheritedConfig, loaded[scope].rawConfig, [`tools.${first}`])
          );
          ctx.ui.notify(`Saved project ${first} = ${second}`, 'info');
          return;
        }

        ctx.ui.notify(
          'Usage: /web-agent mode <compact|preview|verbose> or /web-agent mode <tool> <inherit|compact|preview|verbose>',
          'info'
        );
        return;
      }

      if (!action || action === 'settings') {
        const loaded = await load();
        const initialScope: PresentationScope = 'project';
        // Settings screens are TUI-only. RPC may select top-level actions, but
        // must not descend into a section picker it cannot render.
        if (!isTuiContext(ctx)) {
          ctx.ui.notify(tuiSettingsGuidance(undefined, loaded), 'info');
          return;
        }
        const section = await openSettingsSectionMenu(ctx);
        if (!section) return;

        const result = section === 'presentation'
          ? await openPresentationSettingsUi(ctx, loaded, initialScope)
          : section === 'backends'
            ? await openBackendSettingsUi(ctx, loaded, initialScope)
            : await openResultsSettingsUi(ctx, loaded, initialScope);

        if (!result || result.action === 'cancel') {
          return;
        }

        if (result.action === 'reset-results') {
          await resetResults(result.scope);
          ctx.ui.notify(`Reset ${result.scope} result-length config`, 'info');
          return;
        }

        if (result.action === 'reset') {
          await reset(result.scope);
          ctx.ui.notify(`Reset ${result.scope} config`, 'info');
          return;
        }

        if (section === 'presentation' && result.action === 'save') {
          await save(
            result.scope,
            collapsePresentationConfigToOverride(
              result.config,
              getInheritedConfigForScope(loaded, result.scope),
              loaded[result.scope].rawConfig,
              result.presentationEdits
            )
          );
          ctx.ui.notify(`Saved ${result.scope} presentation config`, 'info');
          return;
        }

        if (section === 'results' && result.action === 'save-results') {
          await saveResults(result.scope, result.override);
          ctx.ui.notify(`Saved ${result.scope} result-length config`, 'info');
          return;
        }

        if (result.action !== 'save') return;
        await saveBackends(
          result.scope,
          collapseBackendConfigToOverride(
            result.backends,
            getInheritedBackendsForScope(loaded, result.scope),
            loaded[result.scope].rawBackends
          )
        );
        ctx.ui.notify(`Saved ${result.scope} backend config`, 'info');
        return;
      }

      ctx.ui.notify(
        'Use /web-agent, /web-agent show, /web-agent doctor, /web-agent changelog, /web-agent reset project, or /web-agent settings',
        'info'
      );
    }
  });
}
