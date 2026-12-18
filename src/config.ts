import type { ImmutableObject } from 'jimu-core'

export interface Config {
  googleMapsApiKey: string
}

export type IMConfig = ImmutableObject<Config>
