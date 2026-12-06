/* Datos de bus del GTFS DTPM. El repositorio lleva buses.json vacío hasta revisar sus condiciones de uso. */
import type { Schedule } from '../api'
import data from './buses.json'

export const buses = data as unknown as {
  source: string
  stops: { name: string; coordinates: [number, number] }[]
  streets: Record<string, Record<Schedule, { routes: string[]; busesPerHour: number }>>
}
