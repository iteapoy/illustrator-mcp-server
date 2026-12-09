/**
 * 全ツールの annotations。判定基準は src/tools/modify/shared.ts の annotations 定数を参照。
 * ツールを足したらここにも追加する。
 */
import { describe, expect, it } from 'vitest';
import { registerAllTools } from '../../src/tools/registry.js';

type Annotations = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };

function collectAnnotations(): Record<string, Annotations> {
  const out: Record<string, Annotations> = {};
  registerAllTools({
    registerTool(name, config) {
      expect(out, `Duplicate registration: ${name}`).not.toHaveProperty(name);
      out[name] = config.annotations as Annotations;
    },
  });
  return out;
}

const READ = [
  'check_contrast', 'check_text_consistency', 'convert_coordinate', 'find_objects', 'get_artboards', 'get_colors',
  'get_document_info', 'get_document_structure', 'get_effects', 'get_groups', 'get_guidelines', 'get_images',
  'get_layers', 'get_overprint_info', 'get_path_items', 'get_selection', 'get_separation_info', 'get_symbols',
  'get_text_frame_detail', 'list_fonts', 'list_graphic_styles', 'list_pattern_swatches', 'list_text_frames', 'list_text_styles',
  'preflight_check',
];

// 足すだけ、または中身を変えずに配置だけ変えるもの。
// 画面表示だけを切り替える toggle_prepress_view もここ（トグルなので冪等ではない）
const ADDITIVE = [
  'align_objects', 'create_cut_line', 'create_document', 'create_ellipse', 'create_line', 'create_path', 'create_path_text',
  'create_pattern_swatch', 'create_rectangle', 'create_spot_swatch', 'create_text_frame', 'duplicate_objects', 'import_svg_as_editable', 'move_to_layer',
  'open_document', 'place_color_chips', 'place_image', 'place_style_guide', 'resize_for_variation', 'set_z_order',
  'toggle_prepress_view',
];

// 選択・セッション設定だけを変え、同じ引数で何度呼んでも同じ状態になるもの
const ADDITIVE_IDEMPOTENT = ['select_objects', 'set_illustrator_version', 'set_workflow'];

// 消す・既存の値やファイルを上書きしうるもの
const DESTRUCTIVE = [
  'create_guide', 'create_symbol', 'delete_guide', 'edit_path', 'expand_appearance', 'expand_image_trace', 'join_paths', 'make_blend',
  'make_compound_path', 'make_envelope', 'make_live_repeat', 'mirror_object', 'outline_stroke', 'pathfinder', 'release_compound_path',
  'apply_graphic_style', 'apply_pattern_swatch', 'apply_text_style', 'batch_create_apply_pattern_swatches', 'close_document', 'convert_to_outlines',
  'create_crop_marks', 'create_gradient', 'delete_objects', 'export', 'export_pdf', 'extract_design_tokens',
  'group_objects', 'manage_artboards', 'manage_datasets', 'manage_layers', 'manage_linked_images',
  'make_trap_stroke', 'manage_swatches', 'modify_object', 'place_symbol', 'replace_color', 'save_document',
  'rasterize_artwork', 'simplify_paths', 'trace_image', 'undo', 'ungroup_objects',
];

describe('tool annotations (T12)', () => {
  const all = collectAnnotations();

  it('classifies every registered tool exactly once', () => {
    const listed = [...READ, ...ADDITIVE, ...ADDITIVE_IDEMPOTENT, ...DESTRUCTIVE].sort();
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual(Object.keys(all).sort());
  });

  const categories = [
    { label: 'read-only', names: READ, readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    { label: 'non-destructive write', names: ADDITIVE, readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    { label: 'idempotent write', names: ADDITIVE_IDEMPOTENT, readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    { label: 'destructive write', names: DESTRUCTIVE, readOnlyHint: false, destructiveHint: true },
  ];

  it.each(categories)('sets annotations for $label tools', ({ names, label, ...hints }) => {
    for (const name of names) {
      expect.soft(all[name], `${name} (${label})`).toMatchObject({ ...hints, openWorldHint: false });
    }
  });
});
