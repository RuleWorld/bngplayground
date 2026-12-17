import { McpServer } from '@modelcontextprotocol/server';
import { createDefaultRuleHubClient, type RuleHubClient } from './rulehub.js';
import {
  MCP_APPS_EXTENSION_ID,
  createAppResourceReadResult,
  createAppToolMeta,
  listAppResources,
  readAppResource,
} from './apps.js';
import { registerRuleHubResource } from './resources/rulehub.js';
import { getToolDefinitions, RETIRED_MCP_TOOLS, type ToolProfile } from './toolRegistry.js';
import { createToolErrorResult } from './services/engine.js';

export interface BuildServerOptions {
  profile?: ToolProfile;
  ruleHubClient?: RuleHubClient;
  requestStateVerify?: (state: string) => unknown | Promise<unknown>;
}

const SERVER_INSTRUCTIONS = [
  'BioNetGen/RuleWorld MCP server (powered by BNG3 WebAssembly).',
  'Use parse_bngl to inspect supplied BNGL and validate_model to check semantic and engine compatibility.',
  'Use direct BNGL authoring and edit_model for deterministic edits.',
  'Use search_models for RuleHub discovery, then read the returned rulehub://model/{id} resource for exact BNGL and provenance.',
  'Stable profile names are the supported contract. Retired legacy tools are documented in docs/MCP_MIGRATION_v1.md.',
].join(' ');

export function resolveToolProfile(value: string | undefined = process.env.BNG_MCP_PROFILE): ToolProfile {
  const profile = value?.trim() || 'stable';
  if (profile !== 'stable' && profile !== 'full') {
    throw new Error(`Unknown BNG_MCP_PROFILE "${profile}". Expected "stable" or "full".`);
  }
  return profile;
}

function registerAppResources(server: McpServer): void {
  for (const resource of listAppResources()) {
    server.registerResource(
      resource.name,
      resource.uri,
      {
        title: resource.title,
        description: resource.description,
        mimeType: resource.mimeType,
        _meta: resource._meta,
      },
      async (uri) => readAppResource(uri.href),
    );
  }
}

export function buildServer(options: BuildServerOptions = {}): McpServer {
  const profile = resolveToolProfile(options.profile);
  const server = new McpServer(
    { name: 'bngplayground-mcp-server', version: '1.0.0' },
    {
      instructions: SERVER_INSTRUCTIONS,
      supportedProtocolVersions: ['2026-07-28'],
      capabilities: {
        tools: {},
        resources: {},
        extensions: {
          [MCP_APPS_EXTENSION_ID]: {},
        },
      } as never,
      ...(options.requestStateVerify
        ? { requestState: { verify: options.requestStateVerify } }
        : {}),
    },
  );

  for (const definition of getToolDefinitions(profile)) {
    const appMetadata = definition.appResourceUri
      ? createAppToolMeta(definition.appResourceUri)
      : {};
    server.registerTool(
      definition.name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
        outputSchema: definition.outputSchema,
        annotations: definition.annotations,
        _meta: {
          ...appMetadata,
          'bngplayground/category': definition.category,
          'bngplayground/profile': profile,
          ...(definition.metadata ?? {}),
        },
      },
      async (args, ctx) => definition.handler(args as Record<string, unknown>, ctx.mcpReq.signal),
    );
  }

  registerAppResources(server);
  registerRuleHubResource(server, options.ruleHubClient ?? createDefaultRuleHubClient());

  const protocolServer = server.server as unknown as {
    _requestHandlers?: Map<string, (request: any, extra: any) => Promise<any>>;
  };
  const baseCallToolHandler = protocolServer._requestHandlers?.get('tools/call');
  if (protocolServer._requestHandlers && baseCallToolHandler) {
    protocolServer._requestHandlers.set('tools/call', async (request: any, extra: any) => {
      const toolName = request?.params?.name;
      const retired = typeof toolName === 'string' ? RETIRED_MCP_TOOLS[toolName] : undefined;
      if (retired) {
        return createToolErrorResult({
          code: retired.code,
          tool: toolName,
          error: `The legacy "${toolName}" tool has been retired in BNG3 PR-P5.`,
          diagnosis: retired.reason,
          recovery: `Use ${retired.replacement}. See docs/MCP_MIGRATION_v1.md.`,
          severity: 'fatal',
        });
      }
      return baseCallToolHandler(request, extra);
    });
  }

  return server;
}

export function listRegisteredTools(profile?: ToolProfile) {
  return getToolDefinitions(resolveToolProfile(profile));
}

export { createAppResourceReadResult };
