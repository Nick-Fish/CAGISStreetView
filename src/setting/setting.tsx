/** @jsx jsx */
import { React, jsx } from 'jimu-core'
import type { AllWidgetSettingProps } from 'jimu-for-builder'
import { MapWidgetSelector, SettingSection, SettingRow } from 'jimu-ui/advanced/setting-components'
import { TextInput } from 'jimu-ui'
import type { IMConfig } from '../config'

export default class Setting extends React.PureComponent<AllWidgetSettingProps<IMConfig>> {
  onMapWidgetSelected = (useMapWidgetIds: string[]) => {
    this.props.onSettingChange({ id: this.props.id, useMapWidgetIds })
  }

  onApiKeyChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    this.props.onSettingChange({
      id: this.props.id,
      config: this.props.config.set('googleMapsApiKey', e.target.value)
    })
  }

  render () {
    return (
      <div css={{ padding: '16px' }}>
        <SettingSection title="Map">
          <SettingRow label="Select map" flow="wrap">
            <MapWidgetSelector
              onSelect={this.onMapWidgetSelected}
              useMapWidgetIds={this.props.useMapWidgetIds ?? []}
            />
          </SettingRow>
        </SettingSection>

        <SettingSection title="Google Maps">
          <SettingRow label="API Key" flow="wrap">
            <TextInput
              value={this.props.config?.googleMapsApiKey ?? ''}
              onChange={this.onApiKeyChange}
              placeholder="Paste your Google Maps JS API key"
              css={{ width: '100%' }}
            />
          </SettingRow>
          <p css={{ fontSize: '12px', color: '#666', marginTop: '8px', lineHeight: 1.5 }}>
            Requires a Google Maps JavaScript API key with Street View enabled.
            Enable the <em>Maps JavaScript API</em> in Google Cloud Console.
          </p>
        </SettingSection>
      </div>
    )
  }
}
