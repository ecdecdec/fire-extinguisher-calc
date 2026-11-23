// Типы расчётного ядра и форматов данных (обёртка над UMD-модулями ../js/*.js).

export type BuildingKind = 'public' | 'industrial' | 'warehouse';
export type CategoryId = 'PUB' | 'CA' | 'CB' | 'CV1' | 'CV2' | 'CV3' | 'CV4' | 'CG' | 'CD';
export type FireClass = 'A' | 'B' | 'C' | 'D' | 'E';
export type AgentType = 'powder' | 'co2' | 'foam' | 'emulsion' | 'shield';
export type ExtinguisherKind = 'portable' | 'wheeled' | 'shield';
export type SignType = 'op' | 'ou' | 'x' | 'pk' | 'btn' | 'tel' | 'post' | 'exit';

export interface RoomData {
  id: string;
  name: string;
  purpose: string;
  area: number | string;
  count: number | string;
  length: number | string;
  width: number | string;
  category: CategoryId;
  classes: FireClass[];
  sensitive: boolean;
  autoSuppression: boolean;
  forceType: string;
  t5: string;
  t5Alt: number;
  more?: boolean;
  purposeSet?: boolean;
  autoArea?: number;
  stepsL?: number | string;
  stepsW?: number | string;
  bp?: number | string;
  fallbackName?: string;
}

export interface PlanMark {
  id: string;
  k: string;
  u: number;
  v: number;
  t: SignType;
  code: string;
  extra?: boolean;
}

export interface FloorPlanState {
  open: boolean;
  view: 'fact' | 'want';
  pos: Record<string, [number, number]> | null;
  ext: PlanMark[];
}

export interface BlueprintRoom {
  id: number | string;
  poly: [number, number][];
  bbox: number[];
  lx: number;
  ly: number;
}

export interface BlueprintData {
  img: string;
  w: number;
  h: number;
  scale: number;
  rooms: BlueprintRoom[];
}

export interface FloorData {
  id: string;
  name: string;
  installedOP: number | string;
  installedOU: number | string;
  rooms: RoomData[];
  plan: FloorPlanState;
  blueprint?: BlueprintData | null;
}

export interface BuildingData {
  name: string;
  address: string;
  owner: string;
  inspector: string;
  date: string;
  kind: BuildingKind;
  autoSuppressionAll: boolean;
}

export interface InspectionObject {
  id: string;
  example: string;
  building: BuildingData;
  floors: FloorData[];
}

export interface CalcOptions {
  rounding: 'proportional' | 'block';
  poolSmallRooms: boolean;
  onlyPowderAndCO2: boolean;
  wheeled: boolean;
  floorMinAll: boolean;
}

export interface InspectorProfile {
  name: string;
  position: string;
  department: string;
}

export type AppLocale = 'ru' | 'kk';

export interface StoreUiState {
  steps: boolean;
  step: number;
  locale?: AppLocale;
  profile?: InspectorProfile;
}

export interface PersistedStoreV2 {
  version: number;
  currentId: string;
  objects: InspectionObject[];
  options: CalcOptions;
  ui: StoreUiState;
}

// ---------- FireNorms ----------

export interface NormSource {
  id: string;
  short: string;
  title: string;
}

export interface NormClause {
  ref: string;
  text: string;
}

export interface FireClassDef {
  label: string;
  name: string;
}

export interface CategoryDef {
  label: string;
  name: string;
}

export interface ExtinguisherTypeDef {
  code: string;
  name: string;
  agent: AgentType;
}

export interface Table1Row {
  title: string;
  area: number;
  classes: Partial<Record<FireClass, string[]>>;
}

export interface Table5Option {
  code: string;
  n: number;
  agent: AgentType;
  wheeled?: boolean;
}

export interface Table5Entry {
  title: string;
  basis: 'per100' | 'upTo100' | 'perUnit' | 'fixed';
  items: { options: Table5Option[] }[];
}

export interface FireNormsApi {
  VERSION: string;
  SOURCES: NormSource[];
  CLAUSES: Record<string, NormClause>;
  FIRE_CLASSES: Record<FireClass, FireClassDef>;
  CATEGORIES: Record<CategoryId, CategoryDef>;
  PORTABLE_TYPES: Record<string, ExtinguisherTypeDef>;
  T1_COLUMNS: string[];
  FALLBACK_ROW: string;
  TABLE1: Record<string, Table1Row>;
  WHEELED_TYPES: Record<string, ExtinguisherTypeDef>;
  T2_COLUMNS: string[];
  TABLE2: Record<string, Table1Row>;
  TABLE5: Record<string, Table5Entry>;
  DISTANCE: { PUBLIC: number; ABV: number; G: number; D: number };
}

// ---------- FireEngine ----------

export interface CalcLine {
  kind: ExtinguisherKind;
  typeId: string;
  code: string;
  name: string;
  agent: AgentType;
  charge: string;
  classes: FireClass[];
  marks: Record<string, string>;
  recommended: boolean;
  viaP9: boolean;
  forced: boolean;
  count: number;
  basis: string;
}

export interface CalcStep {
  ref: string;
  text: string;
  kind?: string;
}

export interface CalcMatrixCell {
  n: number;
  mark: string;
  chosen: boolean;
}

export interface CalcMatrixRow {
  cls: FireClass;
  area: number;
  rowTitle: string;
  fallback: boolean;
  cells: CalcMatrixCell[];
}

export interface CalcMatrix {
  columns: { id: string; code: string }[];
  rows: CalcMatrixRow[];
}

export interface CalcAlternative {
  typeId?: string;
  t5Alt?: number;
  code?: string;
  name?: string;
  count?: number;
  recommended?: boolean;
  text: string;
}

export interface CalcPlacement {
  room: string;
  length: number;
  width: number;
  limit: number;
  why: string;
  points: number;
  wallPoints: number | null;
}

export interface CalcUnit {
  id: string;
  kind: 'table1' | 'table5' | 'exempt' | 'floorMin';
  title: string;
  byRules?: boolean;
  rooms: { id: string; name: string; area: number; count: number }[];
  roomCount: number;
  count: number;
  pooled: boolean;
  area: number;
  areaLabel: string;
  category: CategoryId | null;
  categoryLabel: string;
  rowTitle: string;
  rowArea: number | null;
  norm: string;
  classes: FireClass[];
  fallback: FireClass[];
  autoSuppression: boolean;
  sensitive?: boolean;
  matrix: CalcMatrix | null;
  lines: CalcLine[];
  steps: CalcStep[];
  warnings: string[];
  notes: string[];
  alternatives: CalcAlternative[];
  placement: CalcPlacement[];
}

export interface FloorCheck {
  requiredOP: number;
  installedOP: number;
  deficitOP: number;
  requiredOU: number;
  installedOU: number;
  deficitOU: number;
  ok: boolean;
}

export interface FloorCalcResult {
  id: string;
  name: string;
  units: CalcUnit[];
  warnings: string[];
  portable: { powder: number; co2: number; other: number };
  wheeled: number;
  check: FloorCheck | null;
  fromPlan: boolean;
}

export interface CalcTotal {
  kind: ExtinguisherKind;
  code: string;
  charge: string;
  agent: AgentType;
  name: string;
  count: number;
}

export interface ObjectCheck {
  requiredOP: number;
  installedOP: number;
  deficitOP: number;
  requiredOU: number;
  installedOU: number;
  deficitOU: number;
  floorsChecked: number;
  floorsTotal: number;
  ok: boolean;
  text: string;
}

export interface CalcSummary {
  rooms: number;
  area: number;
  floors: number;
  portable: number;
  wheeled: number;
  shields: number;
}

export interface CalcResult {
  building: Omit<BuildingData, 'autoSuppressionAll'>;
  options: CalcOptions;
  version: string;
  floors: FloorCalcResult[];
  totals: CalcTotal[];
  warnings: string[];
  assumptions: string[];
  placement: string[];
  check: ObjectCheck | null;
  summary: CalcSummary;
}

export interface CalcInput {
  building: Partial<BuildingData>;
  floors: FloorData[];
}

export interface FireEngineApi {
  DEFAULT_OPTIONS: CalcOptions;
  calculate(input: CalcInput, options?: Partial<CalcOptions>): CalcResult;
  methodology(options?: Partial<CalcOptions>, building?: Partial<BuildingData>): string[];
  placement(L: number, W: number, R: number): { points: number; wallPoints: number | null };
  distanceLimit(category: CategoryId | null, building: Partial<BuildingData>): { m: number; why: string };
  toNumber(v: unknown): number;
  countOf(r: Partial<RoomData> & { units?: unknown }): number;
  rowKeyFor(category: CategoryId | null, classes: FireClass[]): string;
  quantity(area: number, sMax: number, n: number, rounding: 'proportional' | 'block'): number;
  summaryCode(result: CalcResult): string;
  lineTitle(l: Pick<CalcLine, 'code' | 'charge'>): string;
  plural(n: number, one: string, few: string, many: string): string;
  fmt(x: number | string): string;
}

// ---------- FirePresets ----------

export interface PurposeItem {
  id: string;
  label: string;
  short: string;
  category?: CategoryId;
  classes?: FireClass[];
  sensitive?: boolean;
  t5?: string;
}

export interface PurposeGroup {
  group: string;
  items: PurposeItem[];
}

export interface BuildingKindDef {
  id: BuildingKind;
  label: string;
  hint: string;
  quick: string[];
  purpose: string;
}

export interface ExampleBuildResult {
  building: Partial<BuildingData>;
  floors: Partial<FloorData>[];
}

export interface ExampleDef {
  title: string;
  build(): ExampleBuildResult;
}

export interface FirePresetsApi {
  PURPOSE_GROUPS: PurposeGroup[];
  BY_ID: Record<string, PurposeItem>;
  BUILDING_KINDS: BuildingKindDef[];
  EXAMPLES: Record<string, ExampleDef>;
  applyPurpose<T extends Partial<RoomData>>(room: T, purposeId: string): T;
  blankRoom(purposeId?: string): Omit<RoomData, 'id'>;
  shortName(purposeId: string): string;
  guessPurpose(name: string): string | null;
}

// ---------- FireSigns ----------

export interface SignItem {
  sign: string;
  group: 'fire' | 'evac';
  ext: boolean;
  badge?: string;
  dark?: boolean;
  short: string;
  name: string;
}

export interface FireSignsApi {
  COLORS: { red: string; green: string; white: string; black: string };
  ITEMS: Record<SignType, SignItem>;
  ORDER: SignType[];
  MARKABLE: SignType[];
  SIGN_NAMES: Record<string, string>;
  typeOf(t: unknown): SignType;
  isExt(t: unknown): boolean;
  item(t: unknown): SignItem;
  color(t: unknown): string;
  signBody(t: unknown): string;
  svgAt(t: unknown, cx: number, cy: number, size: number, font?: string, noBadge?: boolean): string;
  badgeAt(t: unknown, cx: number, cy: number, r: number, font?: string): string;
  icon(t: unknown, size: number, font?: string, noBadge?: boolean): string;
  sprite(): string;
  legendText(t: unknown): string;
}

// ---------- FirePlan ----------

export interface SceneRect {
  key: string;
  roomId: string;
  idx: number;
  copies: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  approx: boolean;
  corridor: boolean;
  sensitive: boolean;
  limit: number;
  check: boolean;
  poly?: [number, number][];
  lx?: number;
  ly?: number;
  fixed?: boolean;
}

export interface ResolvedMark {
  id: string;
  k: string;
  u: number;
  v: number;
  t: SignType;
  isExt: boolean;
  code: string;
  extra: boolean;
  x: number;
  y: number;
  rect: SceneRect;
}

export interface CoverageRun {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CoveragePerRoom {
  area: number;
  bad: number;
  far: number;
  runs: CoverageRun[];
}

export interface CoverageResult {
  total: number;
  bad: number;
  share: number;
  per: Record<string, CoveragePerRoom>;
}

export interface SceneBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  h: number;
}

export interface ViewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloorScene {
  rects: SceneRect[];
  ext: ResolvedMark[];
  cover: CoverageResult;
  box: SceneBox;
  limits: string;
}

export interface AuditFinding {
  level: 'bad' | 'warn';
  floorId: string;
  floor: string;
  text: string;
  what: string;
  place: string;
  ref: string;
  kind: string;
  action: string;
  room: string;
}

export interface FloorAudit extends FloorScene {
  id: string;
  name: string;
  skipped: number;
  marked: boolean;
  hasMarks: boolean;
  findings: AuditFinding[];
}

export interface AuditResult {
  floors: FloorAudit[];
  findings: AuditFinding[];
  checked: number;
  total: number;
  status: 'none' | 'ok' | 'bad';
}

export interface FirePlanApi {
  MAX_RECTS: number;
  instances(
    floor: FloorData,
    building: Partial<BuildingData>,
    floorIndex?: number,
  ): { list: SceneRect[]; skipped: number };
  layout(list: SceneRect[], pos: Record<string, [number, number]> | null | undefined): SceneRect[];
  autoLayout(list: SceneRect[], rowsOnly?: boolean): Record<string, [number, number]>;
  freeze(rects: SceneRect[]): Record<string, [number, number]>;
  bbox(rects: Pick<SceneRect, 'x' | 'y' | 'w' | 'h'>[]): SceneBox;
  view(box: SceneBox): ViewRect;
  blueprintOf(floor: FloorData | null | undefined): BlueprintData | null;
  inPoly(poly: [number, number][], x: number, y: number): boolean;
  at(rects: SceneRect[], x: number, y: number): SceneRect | null;
  snap(rects: SceneRect[], key: string, x: number, y: number): [number, number];
  resolve(rects: SceneRect[], ext: PlanMark[] | null | undefined): ResolvedMark[];
  coverage(rects: SceneRect[], pts: ResolvedMark[]): CoverageResult;
  propose(rects: SceneRect[], floorResult: FloorCalcResult | undefined): PlanMark[];
  scene(rects: SceneRect[], ext: PlanMark[] | null | undefined): FloorScene;
  wantScene(
    rects: SceneRect[],
    floorResult: FloorCalcResult | undefined,
    ext: PlanMark[] | null | undefined,
  ): FloorScene;
  objectsOf(ext: PlanMark[] | null | undefined): PlanMark[];
  gaps(sc: FloorScene): CoverageRun[];
  tally(sc: FloorScene): { op: number; ou: number; other: number; items: Record<string, number> };
  kindsOf(scenes: (FloorScene | null | undefined)[]): SignType[];
  audit(input: CalcInput, result: CalcResult): AuditResult;
  schemes(input: CalcInput, result: CalcResult, au: AuditResult): unknown[];
  svg(sc: FloorScene, width: number, maxHeight: number): { svg: string; width: number; height: number };
  legendSvg(
    kinds: SignType[],
    extra: { draw: string; text: string }[],
    width: number,
  ): { svg: string; width: number; height: number };
}

// ---------- FireLibrary ----------

export interface LibraryItem {
  ref: string;
  text?: string[];
  head?: string[];
  rows?: string[][];
  why?: string;
}

export interface LibraryDoc {
  id: string;
  short: string;
  title: string;
  doc: string;
  status: string;
  use: string;
  items: LibraryItem[];
}

// ---------- FireReport ----------

export interface FireReportApi {
  FONTS: Record<string, Record<string, string>>;
  formatDate(value: string | Date): string;
  fileName(result: CalcResult, date?: Date): string;
  buildDoc(result: CalcResult, meta?: Record<string, unknown>): Record<string, unknown>;
}

// ---------- FireShare & FireVision ----------

export interface FireShareApi {
  pack(obj: InspectionObject): unknown;
  unpack(packed: unknown): Partial<InspectionObject>;
  encode(obj: InspectionObject): Promise<string>;
  decode(code: string): Promise<Partial<InspectionObject>>;
  codeFromHash(hash: string): string;
}

export interface FireVisionApi {
  DEFAULTS: Record<string, number>;
  findRooms(
    rgba: Uint8ClampedArray,
    w: number,
    h: number,
    opts?: Record<string, number>,
  ): { rooms: unknown[]; ms: number };
  scaleFromLength(p1: [number, number], p2: [number, number], meters: number): number;
  scaleFromArea(rooms: unknown[], areaM2: number): number;
  roundAreas(rooms: unknown[], scale: number): number[];
  looksLikeCorridor(room: unknown, scale: number): boolean;
}

// ---------- Объявления UMD-модулей ----------

declare module '../../../js/norms.js' {
  const api: FireNormsApi;
  export default api;
}

declare module '../../../js/engine.js' {
  const api: FireEngineApi;
  export default api;
}

declare module '../../../js/presets.js' {
  const api: FirePresetsApi;
  export default api;
}

declare module '../../../js/signs.js' {
  const api: FireSignsApi;
  export default api;
}

declare module '../../../js/plan.js' {
  const api: FirePlanApi;
  export default api;
}

declare module '../../../js/library.js' {
  const api: LibraryDoc[];
  export default api;
}

declare module '../../../js/report.js' {
  const api: FireReportApi;
  export default api;
}

declare module '../../../js/share.js' {
  const api: FireShareApi;
  export default api;
}

declare module '../../../js/vision.js' {
  const api: FireVisionApi;
  export default api;
}
