import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeToolJsx } from '../tool-executor.js';
import { DESTRUCTIVE_ANNOTATIONS } from './shared.js';

const jsxCode = `
var problem = preflightChecks();
if (problem) {
  writeResultFile(RESULT_PATH, problem);
} else {
  try {
    var p = readParamsFile(PARAMS_PATH), doc = app.activeDocument;
    var item = findItemByUUID(p.uuid), output, pathCount;
    if (!item || isItemEffectivelyLocked(item) || !isItemEffectivelyVisible(item)) {
      throw new Error("Target is missing, locked, or hidden: " + p.uuid);
    }
    if (p.operation === "trace") {
      if (item.typename !== "RasterItem" && item.typename !== "PlacedItem") throw new Error("Select a raster image for Image Trace");
      if (p.trace_preset) {
        var names = app.tracingPresetsList || [], known = false;
        for (var i = 0; i < names.length; i++) if (names[i] === p.trace_preset) known = true;
        if (!known) throw new Error("Image Trace preset not found: " + p.trace_preset);
      }
      output = item.trace();
      try {
        app.redraw();
        if (p.trace_preset && !output.tracing.tracingOptions.loadFromPreset(p.trace_preset)) {
          throw new Error("Illustrator did not load the requested Image Trace preset");
        }
        if (p.trace_preset) app.redraw();
        pathCount = output.tracing.pathCount;
      } catch (traceError) {
        try { output.tracing.releaseTracing(); } catch (rollbackError) {
          throw new Error(traceError.message + "; Illustrator could not release the incomplete tracing");
        }
        throw traceError;
      }
    } else if (p.operation === "expand_trace") {
      if (item.typename !== "PluginItem" || !item.isTracing) throw new Error("Select a live Image Trace result");
      // The input may have been traced by Illustrator's UI immediately before this call.
      app.redraw();
      output = item.tracing.expandTracing(false);
      if (!output || output.typename !== "GroupItem") throw new Error("Illustrator did not return an editable tracing group");
    } else {
      var options = new RasterizeOptions();
      options.resolution = p.resolution === undefined ? 300 : p.resolution;
      options.transparency = p.transparent !== false;
      output = doc.rasterize(item, item.visibleBounds, options);
      if (!output || output.typename !== "RasterItem") throw new Error("Illustrator did not return raster artwork");
    }
    var uuid = reassignUUID(output);
    if (!uuid) throw new Error("Illustrator created artwork but could not assign it a UUID");
    var result = { success: true, uuid: uuid, type: output.typename };
    if (pathCount !== undefined) result.path_count = pathCount;
    writeResultFile(RESULT_PATH, result);
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: e.message, line: e.line });
  }
}
`;

const target = { uuid: z.string().min(1).describe('UUID of the target artwork') };

export function register(server: McpServer): void {
  server.registerTool('trace_image', {
    description: 'Run native Image Trace on a raster or placed image. The result is a live tracing object; use expand_trace for editable vector paths.',
    inputSchema: {
      ...target,
      trace_preset: z.string().min(1).optional().describe('Exact installed Image Trace preset name; omit for Illustrator’s default'),
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, { ...params, operation: 'trace' }, { heavy: true }));

  server.registerTool('expand_image_trace', {
    description: 'Replace a live Image Trace object with a group of editable vector paths.',
    inputSchema: target,
    annotations: DESTRUCTIVE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, { ...params, operation: 'expand_trace' }, { heavy: true }));

  server.registerTool('rasterize_artwork', {
    description: 'Run Illustrator Rasterize, replacing the target with embedded raster artwork within its visible bounds.',
    inputSchema: {
      ...target,
      resolution: z.number().min(72).max(2400).optional().describe('Resolution in PPI, defaults to 300'),
      transparent: z.boolean().optional().describe('Use a transparent background, defaults to true'),
    },
    annotations: DESTRUCTIVE_ANNOTATIONS,
  }, async (params) => executeToolJsx(jsxCode, { ...params, operation: 'rasterize' }, { heavy: true }));
}
