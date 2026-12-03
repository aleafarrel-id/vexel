// The vexel-blue theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in vexel-blue.settings.json and the generated vexel-blue.settings.ts;
// change them with `astryx experimental theme editor set vexel-blue ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {vexelBlueSettings} from './vexel-blue.settings';

export const vexelBlueTheme = defineTheme({
  extends: vexelBlueSettings,
  name: 'vexel-blue',
  localTokens: {
    '--vexel-folder-yellow': '#e2b623',
    '--vexel-file-badge-text': 'var(--color-on-dark)',
    '--vexel-file-badge-blue': '#2563EB',
    '--vexel-file-badge-green': '#16A34A',
    '--vexel-file-badge-orange': '#EA580C',
    '--vexel-file-badge-red': '#DC2626',
    '--vexel-file-badge-sky': '#0284C7',
    '--vexel-file-badge-purple': '#7C3AED',
    '--vexel-file-badge-violet': '#6D28D9',
    '--vexel-file-badge-pink': '#DB2777',
    '--vexel-file-badge-amber': '#D97706',
    '--vexel-file-badge-teal': '#0D9488',
    '--vexel-file-badge-indigo': '#4F46E5',
    '--vexel-file-badge-gray': '#64748B',
  },
  components: {
    dialog: {
      base: {
        backgroundColor: 'var(--color-background-surface)',
        backdropFilter: 'none',
      },
    },
  },
});
