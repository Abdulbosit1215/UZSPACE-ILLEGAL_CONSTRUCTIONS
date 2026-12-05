export type ModelMode = 'hybrid' | 'btc_oscd' | 'siamunet_sr' | 'spectral';
export type ImageryMode = 'esri_wayback' | 'sen2sr_2_5m' | 's2_10m';
export type CompareView = 'swipe' | 'p1' | 'p2';

export interface AnalyzeParams {
  model_mode: ModelMode;
  prob_threshold: number;
  soil_suppression: number;
  field_penalty: number;
  mmu_m2: number;
  weight_btc: number;
  weight_siamunet_sr: number;
  weight_spectral: number;
}

export interface ModelDescriptor {
  id: ModelMode;
  name: string;
  description: string;
}

export interface WaybackRelease {
  release_num: number;
  release_date: string;
  verified_capture_range?: string;
  default_resolution_m?: number;
  title: string;
  tile_url: string;
  metadata_url?: string;
}

export interface WaybackPeriodMeta {
  release_num: number;
  release_date: string;
  capture_date: string;
  resolution_m: number | null;
  source: string;
  layer_name: string;
  verified_live: boolean;
}

export interface WaybackPointMetadata {
  lat: number;
  lon: number;
  period_1: WaybackPeriodMeta;
  period_2: WaybackPeriodMeta;
}

export interface AppConfig {
  app_title: string;
  pilot_area: string;
  period_1: string;
  period_2: string;
  projected_crs: string;
  geographic_crs: string;
  aoi_meta: {
    width: number;
    height: number;
    crs: string;
    bounds_wgs84: [number, number, number, number];
    aoi_area_km2: number;
    valid_overlap_pct: number;
    pixel_size_m: number;
  };
  aoi_geojson: GeoJSON.FeatureCollection;
  defaults: AnalyzeParams & { tuned_on: string };
  models: ModelDescriptor[];
  imagery_modes: {
    esri_wayback: {
      label: string;
      releases: { period_1: WaybackRelease; period_2: WaybackRelease; period_2_spring?: WaybackRelease };
      note: string;
    };
    sen2sr_2_5m: { label: string; p1_layer: string; p2_layer: string; note: string };
    s2_10m: { label: string; p1_layer: string; p2_layer: string; note: string };
  };
  legal_notice: string;
}

export interface ReviewSite {
  site_id: string;
  lat: number;
  lon: number;
  area_m2: number;
  period_1: string;
  period_2: string;
  priority_rank: number;
  priority_reason: string;
  status: 'requires_review';
  evidence_note: string;
  change_type: string;
  confidence: string;
  sensors_used: string;
  review_tier: 'A' | 'B' | 'C';
  cad_class?: 'registered_building' | 'registered_plot' | 'agricultural_parcel' | 'mixed' | 'no_parcel' | null;
  cad_built_frac?: number;
  cad_agr_frac?: number;
  ag_likelihood: number;
  n_subzones: number;
  rectangularity?: number;
  mean_ndti?: number;
  mean_prob: number;
  mean_btc: number;
  mean_siam_sr: number;
  mean_spectral: number;
  delta_ndbi: number;
  delta_ndvi: number;
  delta_bright: number;
  delta_bsi: number;
  road_dist_m: number;
  pre_veg_fraction: number;
  priority_score: number;
}

export interface ValidationPointResult {
  point_id: string;
  suggested_label: string;
  model_output: string;
  category:
    | 'Supported detections'
    | 'False positives'
    | 'Missed changes'
    | 'Correctly unchanged'
    | 'Uncertain cases';
  stratum: string;
  lat: number;
  lon: number;
  matched_site_id: string | null;
  match_distance_m: number | null;
}

export interface SummaryMetrics {
  candidate_change_sites_count: number;
  candidate_change_total_area_m2: number;
  candidate_change_total_area_ha: number;
  diag_supported_detections: number;
  diag_false_positives: number;
  diag_missed_changes: number;
  diag_correctly_unchanged: number;
  diag_uncertain_cases: number;
  diag_total: number;
  tier_counts?: { A: number; B: number; C: number };
}

/** Analyst triage, kept client-side and exported with the CSV. It never changes the official `status` field. */
export type Triage = 'pending' | 'physical_change_confirmed' | 'not_construction';

export interface HistogramBin {
  bin_start: number;
  bin_end: number;
  count: number;
}

export interface AnalyzeResponse {
  params: AnalyzeParams;
  summary: SummaryMetrics;
  review_queue: ReviewSite[];
  validation_results: ValidationPointResult[];
  histogram: HistogramBin[];
  geojson: GeoJSON.FeatureCollection;
}
