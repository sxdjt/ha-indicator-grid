import { LitElement, html, css, PropertyValues, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { HomeAssistant, LovelaceCardEditor, fireEvent } from 'custom-card-helpers';
import { IndicatorGridCardConfig, EntityConfig, ColorConfig, IndicatorCell, HeaderRowConfig, HeaderCellConfig } from './types';
import { evaluateThresholds, ThresholdStyles } from './thresholds';

const CARD_VERSION = '2026.11.30';

console.info(
  `%c  INDICATOR-GRID-CARD  \n%c  Version ${CARD_VERSION}  `,
  'color: black; background: #F2720C; font-weight: 600;',
  'color: black; background: #00a5c9; font-weight: 600;'
);

(window as any).customCards = (window as any).customCards || [];
(window as any).customCards.push({
  type: 'indicator-grid-card',
  name: 'Indicator Grid Card',
  description: 'A card displaying a grid of indicator lights showing entity status',
  preview: true,

  // Suggest this card for entities that naturally map to on/off indicator lights:
  // binary sensors, switches, lights, and input booleans. Other domains (sensors,
  // climate, etc.) are not a clear fit for an indicator grid display.
  getEntitySuggestion: (hass: any, entityId: string) => {
    const entityState = hass?.states?.[entityId];
    if (!entityState) return null;

    const domain = entityId.split('.')[0];
    const indicatorDomains = ['binary_sensor', 'switch', 'light', 'input_boolean'];

    if (!indicatorDomains.includes(domain)) return null;

    return { config: { type: 'custom:indicator-grid-card', entities: [{ entity: entityId }] } };
  },
});

@customElement('indicator-grid-card')
export class IndicatorGridCard extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;
  @state() private config!: IndicatorGridCardConfig;

  // Helper to normalize size values - add "px" if just a number. A blank value (a YAML
  // key left empty is null; a field cleared in the editor is '') uses the default: both
  // became invalid CSS ('null', '') that collapsed the grid.
  private _normalizeSize(value: string | number | null | undefined, defaultValue: string): string {
    if (value === undefined || value === null || value === '') return defaultValue;
    const str = String(value);
    // If it's just digits (with optional decimal), append "px"
    return /^\d+(\.\d+)?$/.test(str) ? `${str}px` : str;
  }

  // A state is numeric only when the whole string is a number. parseFloat reads the
  // leading number of any string, so '192.168.1.1', '2026.11.3' and timestamps got
  // decimals formatting and threshold colors.
  private _toNumber(state: string): number {
    if (typeof state !== 'string' || state.trim() === '') return NaN;
    return Number(state);
  }

  public static async getConfigElement(): Promise<LovelaceCardEditor> {
    // Importing the module registers <indicator-grid-card-editor>; construct it from
    // the module's export (same element as document.createElement would return)
    const { IndicatorGridCardEditor } = await import('./editor');
    return new IndicatorGridCardEditor();
  }

  public static getStubConfig(hass?: any): Partial<IndicatorGridCardConfig> {
    const indicatorDomains = ['binary_sensor', 'switch', 'light', 'input_boolean'];
    const entities = hass?.states
      ? Object.keys(hass.states)
          .filter((id) => indicatorDomains.includes(id.split('.')[0]))
          .slice(0, 6)
          .map((id) => ({ entity: id }))
      : [];

    return {
      columns: 3,
      rows: 2,
      cell_width: '',
      cell_height: 100,
      cell_gap: 5,
      font_size: 16,
      font_weight: 'bold',
      show_icons: false,
      icon_placement: 'above',
      icon_size: 24,
      entities,
      unavailable_text: 'INOP',
      global_colors: {
        on: 'green',
        off: 'gray',
        text: 'white',
        unavailable: 'orange',
        blank: '#333333',
      },
    };
  }

  public setConfig(config: IndicatorGridCardConfig): void {
    if (!config) {
      throw new Error('Invalid configuration');
    }

    // Backward compatibility: if cell_size is set, use it for width and height
    let cellWidth = config.cell_width;
    let cellHeight = config.cell_height;

    if (config.cell_size !== undefined) {
      cellWidth = cellWidth ?? `${config.cell_size}px`;
      cellHeight = cellHeight ?? `${config.cell_size}px`;
    }

    this.config = {
      ...config,
      // README marks entities required, but a config without it crashed the render
      entities: config.entities ?? [],
      columns: config.columns ?? 3,
      rows: config.rows ?? 2,
      cell_width: this._normalizeSize(cellWidth, ''),
      cell_height: this._normalizeSize(cellHeight, '100px'),
      cell_gap: this._normalizeSize(config.cell_gap, '5px'),
      font_size: this._normalizeSize(config.font_size, '16px'),
      font_weight: config.font_weight ?? 'bold',
      show_icons: config.show_icons ?? false,
      icon_placement: config.icon_placement ?? 'above',
      icon_size: this._normalizeSize(config.icon_size, '24px'),
      unavailable_text: config.unavailable_text ?? 'INOP',
      // No text default here: an unset text color means "black or white, whichever
      // contrasts more with the cell fill" (see _getTextColor)
      global_colors: {
        on: 'green',
        off: 'gray',
        unavailable: 'orange',
        blank: '#333333',
        ...config.global_colors,
      },
    };
  }

  public getCardSize(): number {
    if (!this.config) {
      return 2;
    }

    // Parse cell_height - expects pixel values (e.g., "100px", 100)
    const cellHeightStr = this._normalizeSize(this.config.cell_height, '100px');
    const cellHeight = parseFloat(cellHeightStr);

    // Parse cell_gap - expects pixel values (e.g., "5px", 5)
    const cellGapStr = this._normalizeSize(this.config.cell_gap, '5px');
    const cellGap = parseFloat(cellGapStr);

    // Calculate total height in pixels
    const rows = this.config.rows || 2;
    const totalHeight = (rows * cellHeight) + ((rows - 1) * cellGap);

    // Convert to Home Assistant card units (1 unit = 50px)
    // Round up to ensure we allocate enough space
    return Math.ceil(totalHeight / 50);
  }

  // Sections view (grid layout) sizing - 12-column grid system.
  // Reports how many section grid rows the card needs so HA reserves the
  // correct height. A fixed value here clips taller grids, so derive it from
  // the configured rows / cell height the same way getCardSize does.
  public getGridOptions() {
    // HA sections grid geometry: each row is 56px tall with an 8px gap between
    // rows (defaults for --ha-section-grid-row-height / --ha-section-grid-row-gap).
    // A card given N rows is allocated N*56 + (N-1)*8 pixels of height.
    const SECTION_ROW_HEIGHT = 56;
    const SECTION_ROW_GAP = 8;

    const rows = this.config?.rows ?? 2;
    const cellHeight = parseFloat(this._normalizeSize(this.config?.cell_height, '100px'));
    const cellGap = parseFloat(this._normalizeSize(this.config?.cell_gap, '5px'));
    const cardHeight = (rows * cellHeight) + ((rows - 1) * cellGap);

    // Solve N*56 + (N-1)*8 >= cardHeight for N, rounding up so we never clip.
    const gridRows = Math.ceil(
      (cardHeight + SECTION_ROW_GAP) / (SECTION_ROW_HEIGHT + SECTION_ROW_GAP)
    );

    // A cell_height or cell_gap that is not in pixels (e.g. "auto") cannot be counted in
    // section rows; it gave rows: NaN. Take the height of the content instead
    if (!Number.isFinite(gridRows) || gridRows < 1) {
      return {
        rows: 'auto',
        columns: 12,
        min_columns: 3,
      };
    }

    // The grid's height is fixed by rows, cell_height and cell_gap, so gridRows is exact, not
    // an estimate. It is also the minimum: with min_rows: 1 the Layout tab offered fewer
    // rows, and the grid (ha-card is overflow: visible, so focus rings on edge cells are not
    // cut off) drew over the card below, 71px at 3 rows for a 6 x 40px grid (guide D7 rows
    // sweep, 2026-11-30). More rows than this leave space below the grid
    return {
      rows: gridRows,
      columns: 12,
      min_rows: gridRows,
      min_columns: 3,
    };
  }

  protected shouldUpdate(changedProps: PropertyValues): boolean {
    if (!this.config) {
      return false;
    }

    // Always update if config changed
    if (changedProps.has('config')) {
      return true;
    }

    // Check if any of our configured entities changed
    if (changedProps.has('hass')) {
      const oldHass = changedProps.get('hass') as HomeAssistant | undefined;
      if (!oldHass) {
        return true;
      }

      // Get all entity IDs from config (direct entities + template-referenced entities)
      const entityIds = this.config.entities
        .filter((e): e is EntityConfig => e && !!e.entity)
        .map(e => e.entity!);

      const templateEntityIds = this.config.entities
        .filter((e): e is EntityConfig => e && !!e.text_template)
        .flatMap(e => this._extractTemplateEntityIds(e.text_template!));

      // Also track entities referenced in header row cell text templates. A header row
      // without cells, or a cell without text, is skipped rather than throwing.
      const headerEntityIds = (this.config.header_rows || [])
        .flatMap(hr => hr.cells || [])
        .flatMap(cell => this._extractTemplateEntityIds(cell?.text ?? ''));

      const allEntityIds = [...new Set([...entityIds, ...templateEntityIds, ...headerEntityIds])];

      // Check if any of our entities changed
      return allEntityIds.some(entityId => {
        const oldState = oldHass.states[entityId];
        const newState = this.hass.states[entityId];
        return oldState !== newState;
      });
    }

    return true;
  }

  private _computeCell(entityConfig: EntityConfig, stateObj: any): IndicatorCell {
    if (!stateObj || stateObj.state === 'unavailable' || stateObj.state === 'unknown') {
      // Get entity name - prefer custom text, then friendly_name, then entity ID
      const entityName = entityConfig.text ||
                        stateObj?.attributes?.friendly_name ||
                        entityConfig.entity ||
                        'Unknown';
      const unavailableText = this.config.unavailable_text || 'INOP';
      const displayText = `${entityName}\n${unavailableText}`;
      const unavailableBackground = this._getColor('unavailable', entityConfig.colors);

      return {
        entity: entityConfig.entity,
        displayText,
        backgroundColor: unavailableBackground,
        textColor: this._getTextColor(entityConfig.colors, unavailableBackground),
        textOpacity: 1,
        textAlign: entityConfig.text_align,
        state: stateObj?.state,
        clickable: false,
        clickAction: 'none',
        colspan: entityConfig.colspan || 1,
      };
    }

    const state = stateObj.state;
    const displayText = this._getDisplayText(entityConfig, stateObj);
    const backgroundColor = this._getBackgroundColor(state, entityConfig);

    // Check for threshold styles (text_color and font_weight)
    let textColor = this._getTextColor(entityConfig.colors, backgroundColor);
    let fontWeight: string | number | undefined = undefined;

    const numericState = this._toNumber(state);
    if (!isNaN(numericState)) {
      const thresholdStyles = this._getThresholdStyles(numericState, entityConfig.colors) ||
                              this._getThresholdStyles(numericState, this.config.global_colors);
      if (thresholdStyles) {
        if (thresholdStyles.textColor) {
          textColor = thresholdStyles.textColor;
        }
        if (thresholdStyles.fontWeight) {
          fontWeight = thresholdStyles.fontWeight;
        }
      }
    }

    const textOpacity = this._getTextOpacity(state, entityConfig);
    const icon = this._getIcon(state, entityConfig, stateObj);
    const clickAction = entityConfig.click_action || this._getDefaultClickAction(stateObj);

    return {
      entity: entityConfig.entity,
      displayText,
      backgroundColor,
      textColor,
      textOpacity,
      textAlign: entityConfig.text_align,
      fontWeight,
      icon,
      state,
      clickable: clickAction !== 'none',
      clickAction,
      colspan: entityConfig.colspan || 1,
    };
  }

  private _getDisplayText(entityConfig: EntityConfig, stateObj: any): string {
    // Static custom text - return as-is without formatting
    if (entityConfig.text) {
      return entityConfig.text;
    }

    // Template with Jinja2-style filter support
    if (entityConfig.text_template) {
      return this._renderTemplate(entityConfig.text_template, stateObj, entityConfig);
    }

    // Format state value for numeric sensors
    const formattedState = this._formatNumericState(stateObj.state, entityConfig);

    // Default display: if decimals configured and state is numeric, show formatted number
    // Otherwise show friendly name (existing behavior)
    const parsedState = this._toNumber(stateObj.state);
    const hasDecimalsConfig = entityConfig.decimals !== undefined || this.config.decimals !== undefined;

    if (!isNaN(parsedState) && hasDecimalsConfig) {
      return formattedState;
    }

    return stateObj.attributes.friendly_name || entityConfig.entity || '';
  }

  // Render a text_template string, supporting Jinja2-style {{ variable | filter }} syntax.
  // Supported variables: state, name, unit, state_with_unit, entity_id, last_changed, last_updated, attributes.<attr>
  // Supported filters: upper, lower, title, round(n), int, float, replace('a','b'), truncate(n), default('val')
  private _renderTemplate(template: string, stateObj: any, entityConfig: EntityConfig): string {
    return template.replace(/\{\{\s*(.+?)\s*\}\}/g, (_match, expression) => {
      const parts = expression.split('|').map((s: string) => s.trim());
      let value = this._resolveTemplateVariable(parts[0], stateObj, entityConfig);
      for (let i = 1; i < parts.length; i++) {
        value = this._applyTemplateFilter(value, parts[i]);
      }
      return value;
    });
  }

  private _resolveTemplateVariable(variable: string, stateObj: any, entityConfig: EntityConfig): string {
    const formattedState = this._formatNumericState(stateObj.state, entityConfig);
    if (variable === 'state') return formattedState;
    if (variable === 'name') return stateObj.attributes.friendly_name || entityConfig.entity || '';
    if (variable === 'entity_id') return stateObj.entity_id || entityConfig.entity || '';
    if (variable === 'unit') return stateObj.attributes.unit_of_measurement || '';
    if (variable === 'state_with_unit') {
      const unit = stateObj.attributes.unit_of_measurement;
      return unit ? `${formattedState} ${unit}` : formattedState;
    }
    if (variable === 'last_changed') return this._relativeTime(stateObj.last_changed);
    if (variable === 'last_updated') return this._relativeTime(stateObj.last_updated);
    // Support attributes.xxx
    if (variable.startsWith('attributes.')) {
      const attr = variable.slice('attributes.'.length);
      const val = stateObj.attributes[attr];
      return val !== undefined && val !== null ? String(val) : '';
    }
    // Support states('entity_id') to reference any entity's state
    const statesMatch = variable.match(/^states\(['"]([^'"]+)['"]\)$/);
    if (statesMatch) {
      const entity = this.hass.states[statesMatch[1]];
      return entity ? entity.state : '';
    }
    return variable;
  }

  // Convert an ISO 8601 timestamp to a human-readable relative time string.
  // e.g. "just now", "5 minutes ago", "2 hours ago", "3 days ago"
  private _relativeTime(isoTimestamp: string): string {
    if (!isoTimestamp) return '';
    const diffSeconds = Math.floor((Date.now() - new Date(isoTimestamp).getTime()) / 1000);
    // Invalid timestamps produce NaN here; return empty rather than render "NaN days ago"
    if (isNaN(diffSeconds)) return '';
    if (diffSeconds < 60) return 'just now';
    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) return `${diffMinutes} minute${diffMinutes === 1 ? '' : 's'} ago`;
    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? '' : 's'} ago`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
  }

  // Extract entity IDs referenced via states('entity_id') in a template string
  private _extractTemplateEntityIds(template: string): string[] {
    const entityIds: string[] = [];
    const regex = /\{\{\s*states\(['"]([^'"]+)['"]\)/g;
    let match;
    while ((match = regex.exec(template)) !== null) {
      entityIds.push(match[1]);
    }
    return entityIds;
  }

  private _applyTemplateFilter(value: string, filter: string): string {
    // Parse filter name and optional args: e.g. round(2), replace('a','b'), default('N/A')
    const parenIdx = filter.indexOf('(');
    const filterName = parenIdx >= 0 ? filter.slice(0, parenIdx).trim() : filter.trim();
    let args: string[] = [];
    if (parenIdx >= 0) {
      const argsStr = filter.slice(parenIdx + 1, filter.lastIndexOf(')'));
      // Split on commas, strip surrounding quotes/spaces from each arg
      args = argsStr.split(',').map(s => s.trim().replace(/^['"]|['"]$/g, ''));
    }

    switch (filterName) {
      case 'upper':    return value.toUpperCase();
      case 'lower':    return value.toLowerCase();
      case 'title':    return value.replace(/\b\w/g, c => c.toUpperCase());
      case 'round': {
        const decimals = args.length > 0 ? parseInt(args[0], 10) : 0;
        const num = parseFloat(value);
        return isNaN(num) ? value : num.toFixed(isNaN(decimals) ? 0 : decimals);
      }
      case 'int': {
        const num = parseInt(value, 10);
        return isNaN(num) ? (args.length > 0 ? args[0] : '0') : String(num);
      }
      case 'float': {
        const num = parseFloat(value);
        return isNaN(num) ? (args.length > 0 ? args[0] : '0') : String(num);
      }
      case 'replace':
        if (args.length >= 2) return value.split(args[0]).join(args[1]);
        return value;
      case 'truncate': {
        const len = args.length > 0 ? parseInt(args[0], 10) : 255;
        const limit = isNaN(len) ? 255 : len;
        return value.length > limit ? value.slice(0, limit) + '...' : value;
      }
      case 'default':
        return value !== '' ? value : (args.length > 0 ? args[0] : '');
      default:
        return value; // Unknown filter: pass through unchanged
    }
  }

  private _getBackgroundColor(state: string, entityConfig: EntityConfig): string {
    const colors = entityConfig.colors;

    // Check for specific state mapping first
    if (colors?.states && colors.states[state]) {
      return colors.states[state];
    }

    // Check global state mapping
    if (this.config.global_colors?.states && this.config.global_colors.states[state]) {
      return this.config.global_colors.states[state];
    }

    // Check for numeric thresholds
    const numericState = this._toNumber(state);
    if (!isNaN(numericState)) {
      const thresholdStyles = this._getThresholdStyles(numericState, colors) ||
                              this._getThresholdStyles(numericState, this.config.global_colors);
      if (thresholdStyles?.backgroundColor) {
        return thresholdStyles.backgroundColor;
      }
    }

    // Check for on/off states
    if (state === 'on') {
      return this._getColor('on', colors);
    }
    if (state === 'off') {
      return this._getColor('off', colors);
    }

    // Default fallback
    return this._getColor('off', colors);
  }

  private _getThresholdStyles(value: number, colors?: ColorConfig): ThresholdStyles | null {
    // Delegates to the operator-aware evaluator so mixed operators (e.g. a
    // ">=60" band alongside "<40") resolve correctly. See src/thresholds.ts.
    return evaluateThresholds(value, colors?.thresholds);
  }

  private _getColor(type: 'on' | 'off' | 'unavailable' | 'text' | 'blank', entityColors?: ColorConfig): string {
    // Check entity-specific color first
    if (entityColors && entityColors[type]) {
      return entityColors[type]!;
    }

    // Fall back to global color
    if (this.config.global_colors && this.config.global_colors[type]) {
      return this.config.global_colors[type]!;
    }

    // Hard-coded defaults
    const defaults = {
      on: 'green',
      off: 'gray',
      unavailable: 'orange',
      text: 'white',
      blank: '#333333',
    };

    return defaults[type];
  }

  // Text color for a cell: entity color, then global color, then black or white,
  // whichever has the higher WCAG contrast against the fill. The old default was always
  // white, which is under 4.5:1 on the default off (gray) and unavailable (orange) fills.
  private _getTextColor(entityColors: ColorConfig | undefined, background: string): string {
    if (entityColors?.text) return entityColors.text;
    if (this.config.global_colors?.text) return this.config.global_colors.text;
    const rgb = this._resolveRgb(background);
    if (!rgb) return 'white';
    const lin = (c: number) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    const lum = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
    return (lum + 0.05) / 0.05 >= 1.05 / (lum + 0.05) ? 'black' : 'white';
  }

  // [r, g, b] for a hex, rgb() or named color, or undefined when it cannot be resolved
  // here (e.g. var(--token), which only resolves inside the card)
  private _resolveRgb(color: string): [number, number, number] | undefined {
    const hex6 = color.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (hex6) return [parseInt(hex6[1], 16), parseInt(hex6[2], 16), parseInt(hex6[3], 16)];
    const hex3 = color.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i);
    if (hex3) return [parseInt(hex3[1] + hex3[1], 16), parseInt(hex3[2] + hex3[2], 16), parseInt(hex3[3] + hex3[3], 16)];
    const rgb = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (color.startsWith('var(') || typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined;
    // Named colors: let the browser resolve them
    const temp = document.createElement('div');
    temp.style.color = color;
    document.body.appendChild(temp);
    let computed: string;
    try {
      computed = getComputedStyle(temp).color;
    } finally {
      temp.remove();
    }
    const resolved = computed.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return resolved ? [Number(resolved[1]), Number(resolved[2]), Number(resolved[3])] : undefined;
  }

  private _getIcon(state: string, entityConfig: EntityConfig, stateObj: any): string | undefined {
    // Check entity-specific override first
    if (entityConfig && entityConfig.show_icon !== undefined) {
      // Entity explicitly sets show_icon, respect it
      if (!entityConfig.show_icon) {
        return undefined;
      }
      // Entity wants icon, continue to get icon
    } else {
      // No entity override, check global setting
      if (!this.config.show_icons) {
        return undefined;
      }
    }

    // Determine which icon to use based on state
    const iconType = state === 'on' ? 'on' : 'off';

    // Check entity-specific custom icon first
    if (entityConfig && entityConfig.icon && entityConfig.icon[iconType]) {
      return entityConfig.icon[iconType];
    }

    // Fall back to entity's own icon from Home Assistant
    if (stateObj && stateObj.attributes) {
      // Try icon attribute first
      if (stateObj.attributes.icon) {
        return stateObj.attributes.icon;
      }

      // Try entity_picture as fallback (some entities use this)
      // Actually, entity_picture is an image URL, not an icon, so skip this

      // For domains that don't set icon, return a default based on domain
      const domain = stateObj.entity_id.split('.')[0];
      const domainIcons: Record<string, string> = {
        'light': state === 'on' ? 'mdi:lightbulb-on' : 'mdi:lightbulb',
        'switch': state === 'on' ? 'mdi:toggle-switch' : 'mdi:toggle-switch-off',
        'binary_sensor': state === 'on' ? 'mdi:checkbox-marked-circle' : 'mdi:checkbox-blank-circle-outline',
        'sensor': 'mdi:eye',
      };

      if (domainIcons[domain]) {
        return domainIcons[domain];
      }
    }

    // No icon available
    return undefined;
  }

  private _getTextOpacity(state: string, entityConfig: EntityConfig): number {
    // Only dim if state is "off"
    if (state !== 'off') {
      return 1;
    }

    // Check for per-entity dim setting first
    if (entityConfig.dim_off_text !== undefined) {
      return entityConfig.dim_off_text / 100;
    }

    // Fall back to global dim setting
    if (this.config.dim_off_text !== undefined) {
      return this.config.dim_off_text / 100;
    }

    // Default: no dimming
    return 1;
  }

  private _formatNumericState(state: string, entityConfig: EntityConfig): string {
    // Try to parse the state as a number
    const numericState = this._toNumber(state);

    // If not numeric, return original state as-is
    if (isNaN(numericState)) {
      return state;
    }

    // Check for decimals setting - per-entity first, then global
    let decimals: number | undefined;
    if (entityConfig.decimals !== undefined) {
      decimals = entityConfig.decimals;
    } else if (this.config.decimals !== undefined) {
      decimals = this.config.decimals;
    }

    // If no decimals setting configured, return original state
    if (decimals === undefined) {
      return state;
    }

    // Validate decimals range (0-10)
    const validDecimals = Math.max(0, Math.min(10, Math.floor(decimals)));

    // Handle special numeric values (Infinity, -Infinity)
    if (!isFinite(numericState)) {
      return state;
    }

    // Format the number with specified decimal places
    return numericState.toFixed(validDecimals);
  }

  private _getDefaultClickAction(stateObj: any): 'toggle' | 'more-info' | 'none' {
    const domain = stateObj.entity_id.split('.')[0];

    // Toggleable domains
    if (['light', 'switch', 'input_boolean', 'automation', 'fan'].includes(domain)) {
      return 'toggle';
    }

    // Everything else shows more-info
    return 'more-info';
  }

  private _handleClick(cell: IndicatorCell): void {
    if (!cell.clickable || !cell.entity) {
      return;
    }

    if (cell.clickAction === 'toggle') {
      this._toggleEntity(cell.entity);
    } else if (cell.clickAction === 'more-info') {
      this._showMoreInfo(cell.entity);
    }
  }

  private _handleCellKeydown(e: KeyboardEvent, cell: IndicatorCell): void {
    if (!cell.clickable || (e.key !== 'Enter' && e.key !== ' ')) {
      return;
    }
    // Space would otherwise scroll the page
    e.preventDefault();
    this._handleClick(cell);
  }

  private _toggleEntity(entityId: string): void {
    const domain = entityId.split('.')[0];
    this.hass.callService(domain, 'toggle', {
      entity_id: entityId,
    });
  }

  private _showMoreInfo(entityId: string): void {
    fireEvent(this, 'hass-more-info', { entityId });
  }

  private _isHeaderRow(rowIndex: number): boolean {
    if (!this.config.header_rows) {
      return false;
    }
    return this.config.header_rows.some(hr => hr.row_index === rowIndex);
  }

  private _getHeaderRow(rowIndex: number): HeaderRowConfig | undefined {
    if (!this.config.header_rows) {
      return undefined;
    }
    return this.config.header_rows.find(hr => hr.row_index === rowIndex);
  }

  // Process template expressions in header cell text.
  // Supports {{ states('entity_id') }} with optional filters (e.g., | upper).
  private _processHeaderText(text: string): string {
    return text.replace(/\{\{\s*(.+?)\s*\}\}/g, (_match, expression) => {
      const parts = expression.split('|').map((s: string) => s.trim());
      const statesMatch = parts[0].match(/^states\(['"]([^'"]+)['"]\)$/);
      let value: string;
      if (statesMatch) {
        const entity = this.hass.states[statesMatch[1]];
        value = entity ? entity.state : '';
      } else {
        value = parts[0]; // Unknown expression: return as-is
      }
      for (let i = 1; i < parts.length; i++) {
        value = this._applyTemplateFilter(value, parts[i]);
      }
      return value;
    });
  }

  private _renderHeaderCell(headerCell: HeaderCellConfig) {
    const colspan = headerCell.colspan || 1;
    const textAlign = headerCell.text_align || 'center';
    const defaultFontSize = this._normalizeSize(this.config.font_size, '16px');
    const fontSize = this._normalizeSize(headerCell.font_size, defaultFontSize);
    const fontWeight = headerCell.font_weight || this.config.font_weight || 'bold';
    const backgroundColor = headerCell.background_color || this._getColor('blank', undefined);
    const textColor = headerCell.text_color || this._getTextColor(undefined, backgroundColor);
    const displayText = this._processHeaderText(headerCell.text ?? '');

    const cellStyle = {
      'background-color': backgroundColor,
      'color': textColor,
      'font-size': fontSize,
      'font-weight': String(fontWeight),
      'text-align': textAlign,
      'grid-column': `span ${colspan}`,
    };

    return html`
      <div class="cell header-cell" style=${this._styleMap(cellStyle)}>
        <div class="cell-text">
          <div class="text-line">${displayText}</div>
        </div>
      </div>
    `;
  }

  private _renderAllCells() {
    const allCells: any[] = [];
    let entityIndex = 0;

    for (let row = 0; row < this.config.rows; row++) {
      if (this._isHeaderRow(row)) {
        // Render header row
        const headerRow = this._getHeaderRow(row);
        if (headerRow && headerRow.cells) {
          headerRow.cells.forEach(headerCell => {
            allCells.push(this._renderHeaderCell(headerCell));
          });
        }
      } else {
        // Render entity row - track columns filled by colspan
        let colsFilled = 0;
        while (colsFilled < this.config.columns && entityIndex < this.config.entities.length) {
          const entityConfig = this.config.entities[entityIndex];
          const colspan = entityConfig?.colspan || 1;

          // Create and render the cell
          let cell: IndicatorCell;
          if (!entityConfig || !entityConfig.entity) {
            // Text-only or blank cell
            const blankBackground = this._getColor('blank', entityConfig?.colors);
            cell = {
              displayText: entityConfig?.text || '',
              backgroundColor: blankBackground,
              textColor: this._getTextColor(entityConfig?.colors, blankBackground),
              textOpacity: 1,
              textAlign: entityConfig?.text_align,
              clickable: false,
              clickAction: 'none',
              colspan: colspan,
            };
          } else {
            const stateObj = this.hass.states[entityConfig.entity];
            cell = this._computeCell(entityConfig, stateObj);
          }

          allCells.push(this._renderCell(cell));
          colsFilled += colspan;
          entityIndex++;
        }
      }
    }

    return allCells;
  }

  static get styles() {
    return css`
      :host {
        display: block;
        height: 100%;
        position: relative;
        contain: layout;
      }

      ha-card {
        box-shadow: none;
        padding: 0;
        background: transparent;
        border: none;
        position: relative;
        overflow: visible;
        height: 100%;
      }

      .grid-container {
        display: grid;
        width: 100%;
        position: relative;
        min-height: 100%;
      }

      .cell {
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        word-wrap: break-word;
        overflow: hidden;
        padding: 4px;
        box-sizing: border-box;
      }

      .header-cell {
        /* Header cells don't need icon placement classes */
      }

      .cell.icon-above {
        flex-direction: column;
      }

      .cell.icon-below {
        flex-direction: column-reverse;
      }

      .cell.icon-left {
        flex-direction: row;
      }

      .cell.icon-right {
        flex-direction: row-reverse;
      }

      .cell-icon {
        flex-shrink: 0;
      }

      .cell.icon-above .cell-icon,
      .cell.icon-below .cell-icon {
        margin: 2px 0;
      }

      .cell.icon-left .cell-icon,
      .cell.icon-right .cell-icon {
        margin: 0 4px;
      }

      .cell-text {
        min-width: 0;
        word-break: break-word;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
      }

      .text-line {
        line-height: 1.2;
      }

      .cell.clickable {
        cursor: pointer;
      }

      .cell.clickable:hover {
        filter: brightness(1.2);
      }

      .cell.clickable:active {
        filter: brightness(0.8);
      }

      .cell.clickable:focus-visible {
        outline: 2px solid var(--primary-text-color);
        outline-offset: 2px;
      }
    `;
  }

  protected render() {
    if (!this.config || !this.hass) {
      return html``;
    }

    // If cell_width is blank/empty, use 1fr for auto-sizing. A fixed cell_width is the most
    // a column takes: ha-card is overflow: visible, so columns x cell_width wider than the
    // slot drew over the next card (guide D7)
    const cellWidthNormalized = this._normalizeSize(this.config.cell_width, '');
    const columnSize = cellWidthNormalized && cellWidthNormalized.trim() !== ''
      ? `minmax(0, ${cellWidthNormalized})`
      : '1fr';

    const cellHeightNormalized = this._normalizeSize(this.config.cell_height, '100px');
    const cellGapNormalized = this._normalizeSize(this.config.cell_gap, '5px');

    const gridStyle = {
      'grid-template-columns': `repeat(${this.config.columns}, ${columnSize})`,
      'grid-template-rows': `repeat(${this.config.rows}, ${cellHeightNormalized})`,
      'gap': cellGapNormalized,
    };

    return html`
      <ha-card>
        <div class="grid-container" style=${this._styleMap(gridStyle)}>
          ${this._renderAllCells()}
        </div>
      </ha-card>
    `;
  }

  private _colorWithOpacity(color: string, opacity: number): string {
    // If already rgba, extract rgb and apply new opacity
    const rgbaMatch = color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)$/);
    if (rgbaMatch) {
      return `rgba(${rgbaMatch[1]}, ${rgbaMatch[2]}, ${rgbaMatch[3]}, ${opacity})`;
    }

    // Try to convert hex to rgba
    const hexMatch = color.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (hexMatch) {
      const r = parseInt(hexMatch[1], 16);
      const g = parseInt(hexMatch[2], 16);
      const b = parseInt(hexMatch[3], 16);
      return `rgba(${r}, ${g}, ${b}, ${opacity})`;
    }

    // For named colors, we'll need to use a different approach
    // Create a temporary element to get computed color
    const temp = document.createElement('div');
    temp.style.color = color;
    document.body.appendChild(temp);
    let computed: string;
    try {
      computed = getComputedStyle(temp).color;
    } finally {
      // Ensure the temporary element is always removed, even if reading the
      // computed style throws for some reason.
      temp.remove();
    }

    // Extract RGB from computed rgb() or rgba()
    const computedMatch = computed.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (computedMatch) {
      return `rgba(${computedMatch[1]}, ${computedMatch[2]}, ${computedMatch[3]}, ${opacity})`;
    }

    // Fallback: just return the color as-is
    return color;
  }

  private _renderCell(cell: IndicatorCell) {
    // Convert text color to rgba with opacity if needed
    const textColor = cell.textOpacity < 1
      ? this._colorWithOpacity(cell.textColor, cell.textOpacity)
      : cell.textColor;

    const cellStyle: Record<string, string> = {
      'background-color': cell.backgroundColor,
      'color': textColor,
      'font-size': this._normalizeSize(this.config.font_size, '16px'),
      'font-weight': String(cell.fontWeight ?? this.config.font_weight ?? 'bold'),
    };

    // Add grid-column span if colspan is set
    if (cell.colspan && cell.colspan > 1) {
      cellStyle['grid-column'] = `span ${cell.colspan}`;
    }

    // Map text alignment to flexbox justify-content and text-align
    // justify-content: positions content block within the flex cell
    // text-align: controls how wrapped text aligns within text divs
    const alignmentMap: Record<string, string> = {
      'left': 'flex-start',
      'center': 'center',
      'right': 'flex-end',
    };
    if (cell.textAlign) {
      cellStyle['justify-content'] = alignmentMap[cell.textAlign] || 'center';
      cellStyle['text-align'] = cell.textAlign;
    }

    // Determine icon placement class
    const iconPlacementClass = cell.icon
      ? `icon-${this.config.icon_placement}`
      : '';

    const iconStyle = {
      '--mdc-icon-size': this._normalizeSize(this.config.icon_size, '24px'),
    };

    // Style for cell-text to match alignment
    const cellTextStyle: Record<string, string> = {};
    if (cell.textAlign) {
      cellTextStyle['align-items'] = alignmentMap[cell.textAlign] || 'center';
    }

    // Check if text contains newlines for multi-line display
    const textLines = cell.displayText.split('\n');

    // Clickable cells are keyboard buttons (Tab to reach, Enter or Space to activate);
    // their accessible name is the cell text. Lit keeps the element across updates, so
    // focus survives state changes.
    return html`
      <div
        class="cell ${cell.clickable ? 'clickable' : ''} ${iconPlacementClass}"
        style=${this._styleMap(cellStyle)}
        role=${cell.clickable ? 'button' : nothing}
        tabindex=${cell.clickable ? '0' : nothing}
        aria-haspopup=${cell.clickable && cell.clickAction === 'more-info' ? 'dialog' : nothing}
        @click=${() => this._handleClick(cell)}
        @keydown=${(e: KeyboardEvent) => this._handleCellKeydown(e, cell)}
      >
        ${cell.icon ? html`<ha-icon class="cell-icon" .icon=${cell.icon} style=${this._styleMap(iconStyle)}></ha-icon>` : ''}
        <div class="cell-text" style=${this._styleMap(cellTextStyle)}>
          ${textLines.map(line => html`<div class="text-line">${line}</div>`)}
        </div>
      </div>
    `;
  }

  private _styleMap(styles: Record<string, string>): string {
    return Object.entries(styles)
      .map(([key, value]) => `${key}: ${value}`)
      .join('; ');
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'indicator-grid-card': IndicatorGridCard;
  }
}
