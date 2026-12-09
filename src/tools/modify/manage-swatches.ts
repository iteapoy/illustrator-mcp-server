import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { executeJsx } from '../../executor/jsx-runner.js';
import { formatToolResult } from '../tool-executor.js';
import { DESTRUCTIVE_ANNOTATIONS, WRITE_ANNOTATIONS, COLOR_HELPERS_JSX, colorSchema, rgbColorSchema, cmykColorSchema } from './shared.js';

/**
 * manage_swatches — スウォッチの追加・更新・削除
 *
 * @see https://ai-scripting.docsforadobe.dev/jsobjref/Swatches/ — Swatches, Swatch
 *
 * JSX API:
 *   Swatches.add() → Swatch
 *   Swatch.name → String (writable)
 *   Swatch.color → Color (writable)
 *   Swatch.remove() → void
 *   Swatches.getByName(name: String) → Swatch
 */
const jsxCode = `
${COLOR_HELPERS_JSX}

var preflight = preflightChecks();
if (preflight) {
  writeResultFile(RESULT_PATH, preflight);
} else {
  try {
    var params = readParamsFile(PARAMS_PATH);
    var doc = app.activeDocument;
    var action = params.action;

    if (action === "add") {
      if (!params.color) {
        writeResultFile(RESULT_PATH, { error: true, message: "color is required for add action" });
      } else {
        var swatch = doc.swatches.add();
        swatch.name = params.name;
        swatch.color = createColor(params.color);
        writeResultFile(RESULT_PATH, appendColorSpaceWarnings({ success: true, action: "add", name: params.name, verified: { swatchCount: doc.swatches.length, name: swatch.name } }));
      }
    } else if (action === "add_spot") {
      var name = params.name;
      for (var s = 0; s < doc.swatches.length; s++) {
        if (doc.swatches[s].name === name) throw new Error("A swatch named '" + name + "' already exists");
      }
      var docColor = doc.documentColorSpace === DocumentColorSpace.CMYK ? "cmyk" : "rgb";
      if (params.color.type !== docColor) throw new Error("The spot's alternate color must use the document color model (" + docColor + ")");
      var spot = doc.spots.add();
      try {
        spot.name = name;
        spot.colorType = ColorModel.SPOT;
        spot.color = createColor(params.color);
        var spotSwatch = doc.swatches.getByName(name);
        if (spotSwatch.color.typename !== "SpotColor" || spotSwatch.color.spot.colorType !== ColorModel.SPOT) {
          throw new Error("Illustrator did not retain the new swatch as a spot color");
        }
        writeResultFile(RESULT_PATH, { success: true, name: spotSwatch.name, type: "SpotColor", color: colorToObject(spot.color) });
      } catch (eSpot) {
        try { spot.remove(); } catch (cleanup) { throw new Error(eSpot.message + "; Illustrator could not remove the incomplete spot swatch"); }
        throw eSpot;
      }
    } else if (action === "update") {
      try {
        var existing = doc.swatches.getByName(params.name);
        if (params.color) {
          existing.color = createColor(params.color);
        }
        writeResultFile(RESULT_PATH, appendColorSpaceWarnings({ success: true, action: "update", name: params.name, verified: { swatchCount: doc.swatches.length, name: existing.name } }));
      } catch(e) {
        writeResultFile(RESULT_PATH, { error: true, message: "Swatch not found: " + params.name });
      }
    } else if (action === "delete") {
      try {
        var toDelete = doc.swatches.getByName(params.name);
        toDelete.remove();
        writeResultFile(RESULT_PATH, { success: true, action: "delete", name: params.name, verified: { swatchCount: doc.swatches.length } });
      } catch(e) {
        writeResultFile(RESULT_PATH, { error: true, message: "Swatch not found: " + params.name });
      }
    } else {
      writeResultFile(RESULT_PATH, { error: true, message: "Unknown action: " + action });
    }
  } catch (e) {
    writeResultFile(RESULT_PATH, { error: true, message: "manage_swatches failed: " + e.message, line: e.line });
  }
}
`;

export function register(server: McpServer): void {
  const spotColor = z.discriminatedUnion('type', [rgbColorSchema, cmykColorSchema]);
  const spotName = z.string().trim().min(1).describe('Spot swatch name');
  server.registerTool('create_spot_swatch', {
    description: 'Create a named native spot-color swatch. Supply an alternate RGB or CMYK color matching the active document. Existing swatches are preserved.',
    inputSchema: {
      name: spotName,
      color: spotColor.describe('Alternate color in the document color model'),
    },
    annotations: WRITE_ANNOTATIONS,
  }, async (params) => {
    const result = await executeJsx(jsxCode, { name: spotName.parse(params.name), color: spotColor.parse(params.color), action: 'add_spot' });
    return formatToolResult(result);
  });

  server.registerTool(
    'manage_swatches',
    {
      title: 'Manage Swatches',
      description:
        'Add, update, or delete swatches in the active document.',
      inputSchema: {
        action: z.enum(['add', 'update', 'delete']).describe('Action to perform'),
        name: z.string().describe('Swatch name'),
        color: colorSchema.describe('Color for add/update (required for add)'),
      },
      annotations: DESTRUCTIVE_ANNOTATIONS,
    },
    async (params) => {
      const result = await executeJsx(jsxCode, params);
      return formatToolResult(result);
    },
  );
}
