// The vexel-blue theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in vexel-blue.settings.json and the generated vexel-blue.settings.ts;
// change them with `astryx experimental theme editor set vexel-blue ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {vexelBlueSettings} from './vexel-blue.settings';

export const vexelBlueTheme = defineTheme({
  extends: vexelBlueSettings,
  name: 'vexel-blue',
  components: {
    dialog: {
      base: {
        backgroundColor: 'var(--color-background-surface)',
        backdropFilter: 'none',
      },
    },
  },
});
