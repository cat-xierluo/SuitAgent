import agenda from './catalog/agenda.json' with { type: 'json' }
import assist from './catalog/assist.json' with { type: 'json' }
import base from './catalog/base.json' with { type: 'json' }
import channels from './catalog/channels.json' with { type: 'json' }
import cli from './catalog/cli.json' with { type: 'json' }
import common from './catalog/common.json' with { type: 'json' }
import connections from './catalog/connections.json' with { type: 'json' }
import extensions from './catalog/extensions.json' with { type: 'json' }
import home from './catalog/home.json' with { type: 'json' }
import gomoku from './catalog/gomoku.json' with { type: 'json' }
import onboarding from './catalog/onboarding.json' with { type: 'json' }
import interfaceText from './catalog/interfaceText.json' with { type: 'json' }
import library from './catalog/library.json' with { type: 'json' }
import legalToolbox from './catalog/legalToolbox.json' with { type: 'json' }
import lostIncome from './catalog/lostIncome.json' with { type: 'json' }
import overtimePay from './catalog/overtimePay.json' with { type: 'json' }
import civilCompensation from './catalog/civilCompensation.json' with { type: 'json' }
import employmentCompensation from './catalog/employmentCompensation.json' with { type: 'json' }
import quickTools from './catalog/quickTools.json' with { type: 'json' }
import matters from './catalog/matters.json' with { type: 'json' }
import caseContacts from './catalog/caseContacts.json' with { type: 'json' }
import modelCapabilities from './catalog/model-capabilities.json' with { type: 'json' }
import modelShutdown from './catalog/model-shutdown.json' with { type: 'json' }
import preferences from './catalog/preferences.json' with { type: 'json' }
import projsetup from './catalog/projsetup.json' with { type: 'json' }
import projwork from './catalog/projwork.json' with { type: 'json' }
import writing from './catalog/writing.json' with { type: 'json' }
import providerGuidance from './catalog/provider-guidance.json' with { type: 'json' }

export const messages: Readonly<Record<string, readonly string[]>> = Object.assign(
  Object.create(null),
  agenda,
  assist,
  base,
  channels,
  cli,
  common,
  connections,
  home,
  gomoku,
  onboarding,
  extensions,
  interfaceText,
  library,
  legalToolbox,
  lostIncome,
  employmentCompensation,
  civilCompensation,
  overtimePay,
  quickTools,
  matters,
  caseContacts,
  modelCapabilities,
  modelShutdown,
  preferences,
  projsetup,
  projwork,
  writing,
  providerGuidance,
)
