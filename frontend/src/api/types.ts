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
/** Propuesta pendiente: los horarios aún no existen en el contrato. */
export type Schedule = 'morning_peak' | 'off_peak' | 'evening_peak'

export interface Api {
  getMap(): Promise<MapResponse>
  getCatalog(): Promise<InterventionType[]>
  getTrafficLight(id: string): Promise<TrafficLight>
  createScenario(body: CreateScenario & { schedule?: Schedule }): Promise<Scenario>
  startRun(scenarioId: string): Promise<Run>
  getRun(id: string): Promise<Run>
  getEdges(runId: string): Promise<EdgeMetrics[]>
  getComparison(scenarioId: string): Promise<Comparison>
}
