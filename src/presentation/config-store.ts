import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_BACKEND_CONFIG,
  extractBackendConfigOverride,
  mergeBackendConfigLayers,
  type BackendConfig,
  type BackendConfigFile,
  type BackendConfigOverride
} from '../backends/config.js';
import {
  DEFAULT_PRESENTATION_CONFIG,
  extractPresentationConfigOverride,
  mergePresentationConfigLayers
} from './config.js';
import {
  DEFAULT_RESULTS_CONFIG,
  extractResultsOverride,
  mergeResultsConfig,
  normalizeLengthLimit
} from '../results/config.js';
import type { ResultsConfig, ResultsConfigFile, ResultsOverride } from '../results/types.js';
import type {
  PresentationConfig,
  PresentationConfigFile,
  PresentationConfigOverride,
  PresentationScope
} from './types.js';

export type PresentationConfigStoreOptions = {
  homeDir?: string;
  projectDir?: string;
};

export type PresentationConfigLayer = {
  path: string;
  exists: boolean;
  rawConfig?: PresentationConfigOverride;
  rawBackends?: BackendConfigOverride;
  rawResults?: ResultsOverride;
  error?: string;
};

export type LoadedPresentationConfig = {
  global: PresentationConfigLayer;
  project: PresentationConfigLayer;
  effectiveConfig: PresentationConfig;
  effectiveBackends: BackendConfig;
  effectiveResults?: ResultsConfig;
};

export function getPresentationConfigPaths(options: PresentationConfigStoreOptions = {}) {
  const homeDir = options.homeDir ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const projectDir = options.projectDir ?? process.cwd();

  return {
    globalPath: path.join(homeDir, '.pi', 'agent', 'extensions', 'pi-web-agent', 'config.json'),
    projectPath: path.join(projectDir, '.pi', 'extensions', 'pi-web-agent', 'config.json')
  };
}

type AgentConfigFile = PresentationConfigFile & BackendConfigFile & ResultsConfigFile;

type LegacyPresentationConfigFile = NonNullable<PresentationConfigFile['presentation']>;

function hasPresentationRoot(parsed: AgentConfigFile) {
  return parsed.presentation !== undefined;
}

async function readPresentationConfigFile(filePath: string): Promise<PresentationConfigLayer> {
  try {
    const rawText = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(rawText) as AgentConfigFile;
    const presentationFile: PresentationConfigFile = hasPresentationRoot(parsed)
      ? parsed
      : { presentation: parsed as LegacyPresentationConfigFile };

    return {
      path: filePath,
      exists: true,
      rawConfig: extractPresentationConfigOverride(presentationFile),
      rawBackends: extractBackendConfigOverride(parsed),
      ...(parsed.results !== undefined ? { rawResults: extractResultsOverride(parsed) } : {})
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return { path: filePath, exists: false };
    }

    const message = error instanceof Error ? error.message : String(error);
    return {
      path: filePath,
      exists: true,
      error: message
    };
  }
}

function serializePresentationConfigOverride(config: PresentationConfigOverride): PresentationConfigFile {
  const presentation: NonNullable<PresentationConfigFile['presentation']> = {};

  if (config.cleared?.length) presentation.cleared = [...config.cleared];

  if (config.defaultMode) {
    presentation.defaultMode = config.defaultMode;
  }

  if (Object.keys(config.tools).length > 0) {
    presentation.tools = config.tools;
  }

  return { presentation };
}

function serializeBackendConfigOverride(config: BackendConfigOverride): BackendConfigFile {
  const backends: NonNullable<BackendConfigFile['backends']> = {};

  if (config.cleared?.length) backends.cleared = [...config.cleared];

  if (config.search && Object.keys(config.search).length > 0) {
    backends.search = { ...config.search };
  }

  if (config.fetch && Object.keys(config.fetch).length > 0) {
    const { apiKey: _apiKey, ...fetch } = config.fetch;
    backends.fetch = { ...fetch };
  }

  if (config.headless && Object.keys(config.headless).length > 0) {
    backends.headless = { ...config.headless };
  }

  if (config.proxy && Object.keys(config.proxy).length > 0) {
    const { password: _password, ...proxy } = config.proxy;
    backends.proxy = { ...proxy };
  }

  if (config.network) {
    backends.network = {
      ...config.network,
      ...(config.network.allowRanges ? { allowRanges: [...config.network.allowRanges] } : {})
    };
  }

  return { backends };
}

async function readConfigFileForWrite(filePath: string): Promise<AgentConfigFile> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as AgentConfigFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      return {};
    }

    throw error;
  }
}

async function fileExists(filePath: string) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function writeConfigFile(filePath: string, config: AgentConfigFile) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(config, null, 2) + '\n', 'utf8');
}

export async function loadPresentationConfigLayers(
  options: PresentationConfigStoreOptions = {}
): Promise<LoadedPresentationConfig> {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const global = await readPresentationConfigFile(globalPath);
  const project = await readPresentationConfigFile(projectPath);

  return {
    global,
    project,
    effectiveConfig: mergePresentationConfigLayers(
      DEFAULT_PRESENTATION_CONFIG,
      global.rawConfig,
      project.rawConfig
    ),
    effectiveBackends: mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      global.rawBackends,
      project.rawBackends
    ),
    effectiveResults: mergeResultsConfig(
      DEFAULT_RESULTS_CONFIG,
      global.rawResults,
      project.rawResults
    )
  };
}

export async function savePresentationConfigScope(
  options: PresentationConfigStoreOptions,
  scope: PresentationScope,
  config: PresentationConfigOverride
) {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const filePath = scope === 'global' ? globalPath : projectPath;
  const existing = await readConfigFileForWrite(filePath);

  await writeConfigFile(filePath, {
    ...existing,
    ...serializePresentationConfigOverride(config)
  });
}

export async function saveBackendConfigScope(
  options: PresentationConfigStoreOptions,
  scope: PresentationScope,
  config: BackendConfigOverride
) {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const filePath = scope === 'global' ? globalPath : projectPath;
  const existing = await readConfigFileForWrite(filePath);

  await writeConfigFile(filePath, {
    ...existing,
    ...serializeBackendConfigOverride(config)
  });
}

export async function saveResultsConfigScope(
  options: PresentationConfigStoreOptions,
  scope: PresentationScope,
  override: ResultsOverride
) {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const filePath = scope === 'global' ? globalPath : projectPath;
  const existing = await readConfigFileForWrite(filePath);
  const next = { ...existing };

  if (override.pageStore === undefined && override.lengthLimit === undefined && !override.cleared?.length) {
    delete next.results;
  } else {
    next.results = {
      ...(override.pageStore !== undefined ? { pageStore: override.pageStore } : {}),
      ...(override.lengthLimit !== undefined ? { lengthLimit: normalizeLengthLimit(override.lengthLimit) } : {}),
      ...(override.cleared?.length ? { cleared: [...override.cleared] } : {})
    };
  }

  await writeConfigFile(filePath, next);
}

export async function resetResultsConfigScope(
  options: PresentationConfigStoreOptions,
  scope: PresentationScope
) {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const filePath = scope === 'global' ? globalPath : projectPath;
  if (!(await fileExists(filePath))) return;
  const existing = await readConfigFileForWrite(filePath);
  const next = { ...existing };
  delete next.results;

  await writeConfigFile(filePath, next);
}

export async function resetPresentationConfigScope(
  options: PresentationConfigStoreOptions,
  scope: PresentationScope
) {
  const { globalPath, projectPath } = getPresentationConfigPaths(options);
  const filePath = scope === 'global' ? globalPath : projectPath;

  await rm(filePath, { force: true });
}
