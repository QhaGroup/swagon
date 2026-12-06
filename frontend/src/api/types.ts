import type { components } from './schema'
type S = components['schemas']
export type MapResponse = S['MapResponse']
export type Intervention = S['Intervention']
export type Scenario = S['Scenario']
export type Run = S['Run']
export type EdgeMetrics = S['EdgeMetrics']
export type Comparison = S['Comparison']
export type TrafficLight = S['TrafficLight']
export type InterventionType = S['InterventionType']
export type CreateScenario = S['CreateScenarioRequest']
export type Zone = S['ZoneInfo']
export type ImpactScore = S['ImpactScore']
export type EdgeImpact = S['EdgeImpact']
/** Propuesta pendiente: los horarios aún no existen en el contrato. */
export type Schedule = 'morning_peak' | 'off_peak' | 'evening_peak'

export interface Api {
  listZones(): Promise<Zone[]>
  getMap(zoneId: string): Promise<MapResponse>
  getCatalog(): Promise<InterventionType[]>
  /** Escenarios del guion de demo (contrato 0.3.0): ya vienen simulados. */
  listPresets(zoneId: string): Promise<Scenario[]>
  getTrafficLight(zoneId: string, id: string): Promise<TrafficLight>
  createScenario(body: CreateScenario & { schedule?: Schedule }): Promise<Scenario>
  startRun(scenarioId: string): Promise<Run>
  getRun(id: string): Promise<Run>
  getEdges(runId: string): Promise<EdgeMetrics[]>
  getComparison(scenarioId: string): Promise<Comparison>
}
