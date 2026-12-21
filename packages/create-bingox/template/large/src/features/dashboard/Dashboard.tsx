import { Section } from '../../components/Section'
import { appConfig } from '../../services/config'
import { session } from '../../stores/session'
import { formatLabel } from '../../shared/format'

export function Dashboard() {
  'use bingox'

  return (
    <Section title={appConfig.title}>
      <p>{formatLabel(session.value)}</p>
    </Section>
  )
}
